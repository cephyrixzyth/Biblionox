--[[--
Biblionox for KOReader.

Signs in with the same user name and sync password as progress sync, and talks to
<server>/api/v2/koreader. Books are named by KOReader's own document id, so nothing
about the file has to match by name.

@module koplugin.biblionox
]]

local DataStorage = require("datastorage")
local Event = require("ui/event")
local InfoMessage = require("ui/widget/infomessage")
local LuaSettings = require("luasettings")
local MultiInputDialog = require("ui/widget/multiinputdialog")
local NetworkMgr = require("ui/network/manager")
local UIManager = require("ui/uimanager")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local json = require("json")
local logger = require("logger")
local ltn12 = require("ltn12")
local md5 = require("ffi/sha2").md5
local socket = require("socket")
local socketutil = require("socketutil")
local util = require("util")
local T = require("ffi/util").template
local _ = require("gettext")

local Biblionox = WidgetContainer:extend{
    name = "biblionox",
    settings = nil,
}

local function show(text, timeout)
    UIManager:show(InfoMessage:new{ text = text, timeout = timeout or 3 })
end

function Biblionox:init()
    self.settings = LuaSettings:open(DataStorage:getSettingsDir() .. "/biblionox.lua")
    self.ui.menu:registerToMainMenu(self)
end

function Biblionox:configured()
    return (self.settings:readSetting("server") and self.settings:readSetting("username") and self.settings:readSetting("userkey")) and true or false
end

--- One JSON request to the server. Returns the decoded body, or nil and an error message.
function Biblionox:request(method, path, body)
    local server = (self.settings:readSetting("server") or ""):gsub("/+$", "")
    local sink = {}
    local payload = body and json.encode(body) or nil
    local headers = {
        ["Accept"] = "application/json",
        ["x-auth-user"] = self.settings:readSetting("username"),
        ["x-auth-key"] = self.settings:readSetting("userkey"),
    }
    if payload then
        headers["Content-Type"] = "application/json"
        headers["Content-Length"] = tostring(#payload)
    end
    socketutil:set_timeout(socketutil.LARGE_BLOCK_TIMEOUT, socketutil.LARGE_TOTAL_TIMEOUT)
    local code, _headers, status = socket.skip(1, require("socket.http").request{
        url = server .. "/api/v2/koreader" .. path,
        method = method,
        headers = headers,
        source = payload and ltn12.source.string(payload) or nil,
        sink = ltn12.sink.table(sink),
    })
    socketutil:reset_timeout()
    if code ~= 200 then
        logger.warn("Biblionox: request failed", method, path, code, status)
        if code == 401 then return nil, _("The server did not accept the user name or sync password.") end
        if code == 404 then return nil, _("This book is not in your Biblionox library.") end
        return nil, T(_("The server could not be reached (%1)."), tostring(status or code))
    end
    local ok, decoded = pcall(json.decode, table.concat(sink))
    if not ok then return nil, _("The server sent an answer KOReader could not read.") end
    return decoded
end

--- Runs fn once the network is up, asking to turn on Wi-Fi if needed.
function Biblionox:online(fn)
    if not self:configured() then
        show(_("Set up the Biblionox server first."))
        return
    end
    if NetworkMgr:willRerunWhenOnline(fn) then return end
    fn()
end

function Biblionox:documentId()
    if not self.ui.document then return nil end
    return self.ui.doc_settings:readSetting("partial_md5_checksum") or util.partialMD5(self.ui.document.file)
end

function Biblionox:bookQuery()
    local props = self.ui.doc_props or {}
    return {
        title = props.display_title or props.title,
        author = props.authors,
    }
end

local function urlencode(s)
    return (tostring(s or ""):gsub("[^%w%-_%.~]", function(c) return string.format("%%%02X", string.byte(c)) end))
end

function Biblionox:lastPercent()
    if self.ui.paging then return self.ui.paging:getLastPercent() end
    return self.ui.rolling:getLastPercent()
end

--- Jumps to the newest position saved by any app, including another copy of the same work.
function Biblionox:pullPosition()
    local document = self:documentId()
    local q = self:bookQuery()
    local body, err = self:request("GET", "/books/" .. document .. "?title=" .. urlencode(q.title) .. "&author=" .. urlencode(q.author))
    if not body then return show(err) end
    if not body.book then return show(_("This book is not in your Biblionox library.")) end
    if not body.progress then return show(_("No position saved yet in other apps.")) end
    local percent = tonumber(body.progress.fraction) or 0
    local place = body.progress.place
    -- The exact place when the server could match it to this file; otherwise the same share of the way through.
    if place and self.ui.paging and tonumber(place) then
        self.ui:handleEvent(Event:new("GotoPage", tonumber(place)))
    elseif place and self.ui.rolling and not tonumber(place) then
        self.ui:handleEvent(Event:new("GotoXPointer", place))
    else
        self.ui:handleEvent(Event:new("GotoPercent", percent * 100))
    end
    show(T(_("Moved to %1 % from %2."), math.floor(percent * 1000 + 0.5) / 10, body.progress.device or _("another app")))
end

function Biblionox:setStatus(status)
    local q = self:bookQuery()
    local body, err = self:request("PUT", "/books/" .. self:documentId() .. "/status", {
        status = status, percentage = self:lastPercent(), device = "KOReader", title = q.title, author = q.author,
    })
    if not body then return show(err) end
    show(status == "finished" and _("Marked as read in Biblionox.") or _("Saved in Biblionox."))
end

function Biblionox:annotations()
    if self.ui.annotation and self.ui.annotation.annotations then
        return self.ui.annotation.annotations
    end
    return self.ui.doc_settings:readSetting("annotations") or {}
end

--- Sends every highlight, note and bookmark in this book. The server keeps them in step,
--- removing ones deleted here.
function Biblionox:pushAnnotations(quiet)
    local list = {}
    for _, a in ipairs(self:annotations()) do
        table.insert(list, {
            datetime = a.datetime, text = a.text, note = a.note, chapter = a.chapter,
            color = a.color, drawer = a.drawer, page = a.page, pageno = a.pageno,
            pos0 = a.pos0, pos1 = a.pos1,
        })
    end
    local q = self:bookQuery()
    local body, err = self:request("PUT", "/books/" .. self:documentId() .. "/annotations", {
        title = q.title, author = q.author, annotations = list,
    })
    if not body then
        if not quiet then show(err) end
        return
    end
    if not quiet then
        show(T(_("Sent %1 highlights and notes to Biblionox."), body.saved or 0))
    end
end

--- Adds the library to KOReader's OPDS catalogue list, signed in with the account password.
function Biblionox:addCatalogue(password)
    local server = (self.settings:readSetting("server") or ""):gsub("/+$", "")
    local servers = G_reader_settings:readSetting("opds_servers") or {}
    local url = server .. "/opds/v1.2/catalog"
    for _, s in ipairs(servers) do
        if s.url == url then return show(_("Biblionox is already in the OPDS catalogue.")) end
    end
    table.insert(servers, { title = "Biblionox", url = url, username = self.settings:readSetting("username"), password = password })
    G_reader_settings:saveSetting("opds_servers", servers)
    show(_("Added. Open it from Search > OPDS catalog."))
end

function Biblionox:setup()
    local dialog
    dialog = MultiInputDialog:new{
        title = _("Biblionox server"),
        fields = {
            { text = self.settings:readSetting("server") or "", hint = _("Server address, e.g. https://books.example.com") },
            { text = self.settings:readSetting("username") or "", hint = _("User name") },
            { text = "", hint = _("Sync password (from Biblionox > Devices)"), text_type = "password" },
        },
        buttons = {{
            { text = _("Cancel"), id = "close", callback = function() UIManager:close(dialog) end },
            { text = _("Save"), callback = function()
                local fields = dialog:getFields()
                UIManager:close(dialog)
                self.settings:saveSetting("server", util.trim(fields[1]))
                self.settings:saveSetting("username", util.trim(fields[2]))
                if fields[3] ~= "" then self.settings:saveSetting("userkey", md5(fields[3])) end
                self.settings:flush()
                self:online(function()
                    local body, err = self:request("GET", "/books/" .. string.rep("0", 32))
                    show(body and _("Connected to Biblionox.") or err)
                end)
            end },
        }},
    }
    UIManager:show(dialog)
    dialog:onShowKeyboard()
end

function Biblionox:askCataloguePassword()
    local dialog
    dialog = MultiInputDialog:new{
        title = _("Add Biblionox to the OPDS catalogue"),
        fields = {{ text = "", hint = _("Your Biblionox account password"), text_type = "password" }},
        buttons = {{
            { text = _("Cancel"), id = "close", callback = function() UIManager:close(dialog) end },
            { text = _("Add"), callback = function()
                local fields = dialog:getFields()
                UIManager:close(dialog)
                self:addCatalogue(fields[1])
            end },
        }},
    }
    UIManager:show(dialog)
    dialog:onShowKeyboard()
end

function Biblionox:addToMainMenu(menu_items)
    local in_book = self.ui.document ~= nil
    menu_items.biblionox = {
        text = _("Biblionox"),
        sorting_hint = "tools",
        sub_item_table = {
            { text = _("Server and sign-in"), keep_menu_open = true, callback = function() self:setup() end },
            { text = _("Add library to OPDS catalogue"), enabled_func = function() return self:configured() end,
              callback = function() self:askCataloguePassword() end },
            { text = _("Go to latest position from other apps"), enabled_func = function() return in_book and self:configured() end,
              callback = function() self:online(function() self:pullPosition() end) end },
            { text = _("Send highlights and notes"), enabled_func = function() return in_book and self:configured() end,
              callback = function() self:online(function() self:pushAnnotations(false) end) end },
            { text = _("Send highlights when closing a book"), checked_func = function() return self.settings:isTrue("push_on_close") end,
              callback = function() self.settings:toggle("push_on_close"); self.settings:flush() end },
            { text = _("Mark as read"), enabled_func = function() return in_book and self:configured() end,
              callback = function() self:online(function() self:setStatus("finished") end) end },
            { text = _("Mark as reading"), enabled_func = function() return in_book and self:configured() end,
              callback = function() self:online(function() self:setStatus("reading") end) end },
        },
    }
end

function Biblionox:onCloseDocument()
    if self.settings:isTrue("push_on_close") and self:configured() and NetworkMgr:isOnline() then
        local ok, err = pcall(self.pushAnnotations, self, true)
        if not ok then logger.warn("Biblionox: could not send highlights", err) end
    end
end

return Biblionox
