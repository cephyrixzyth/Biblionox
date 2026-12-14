--[[
Drives a real KOReader build without a screen, for the device round-trip tests.

Run from inside an unpacked KOReader (so its own Lua modules, plugins and crengine load):

    cd <koreader> && ./luajit <this file>

Steps come in as JSON in KO_STEPS; results go to stdout as one line starting with KO_RESULT.
KO_HOME (or XDG_CONFIG_HOME with KO_MULTIUSER=1) keeps each simulated KOReader's settings
apart, so two runs with different homes act as two devices.
]]

io.stdout:setvbuf("line")
os.setlocale("C", "numeric")
require("setupkoenv")

G_defaults = require("luadefaults"):open()
local DataStorage = require("datastorage")
G_reader_settings = require("luasettings"):open(DataStorage:getDataDir() .. "/settings.reader.lua")

require("dbg"):turnOff()
local logger = require("logger")
logger:setLevel(os.getenv("KO_DEBUG") and logger.levels.dbg or logger.levels.warn)

-- No window and no input device, as in KOReader's own unit tests.
einkfb = require("ffi/framebuffer") --luacheck: ignore
einkfb.dummy = true --luacheck: ignore
local Device = require("device")
Device.screen:init()
require("document/canvascontext"):init(Device)
Device.input.dummy = true

local json = require("json")
local payload = assert(os.getenv("KO_STEPS"), "KO_STEPS is not set")
local steps = json.decode(payload)
local profile = steps.profile or {}

-- One device per KO_HOME: a fixed id and name, so pulls from the other device aren't ignored.
G_reader_settings:saveSetting("device_id", profile.device_id or "roundtrip-device")
G_reader_settings:saveSetting("extra_plugin_paths", profile.plugin_paths or {})
G_reader_settings:saveSetting("document_metadata_folder", "dir")
G_reader_settings:flush()

-- Only the plugins under test load, so nothing else touches the network or the settings.
local PluginLoader = require("pluginloader")
local wanted = { kosync = true, biblionox = true }
local discover = PluginLoader._discover
PluginLoader._discover = function(self)
    local list = {}
    for _, p in ipairs(discover(self)) do
        if wanted[p.name] then table.insert(list, p) end
    end
    return list
end

-- Every message KOReader would show, so tests can check what the reader was told.
local UIManager = require("ui/uimanager")
local messages = {}
local show = UIManager.show
UIManager.show = function(self, widget, ...)
    if type(widget) == "table" and type(widget.text) == "string" then
        table.insert(messages, widget.text)
    end
    return show(self, widget, ...)
end

local Event = require("ui/event")
local util = require("util")

local function fail(msg)
    print("KO_RESULT " .. json.encode({ error = tostring(msg), messages = messages }))
    os.exit(1)
end

-- ------------------------------------------------------------------ OPDS

--- Browses a catalogue with KOReader's own OPDS browser code and downloads the books asked for.
local function opds(step)
    package.path = "plugins/opds.koplugin/?.lua;" .. package.path
    local OPDSBrowser = require("opdsbrowser")
    -- The browser is a menu widget; only its feed and download methods are used here.
    local browser = setmetatable({
        settings = {}, servers = {}, downloads = {}, pending_syncs = {},
        root_catalog_username = step.username,
        root_catalog_password = step.password,
    }, { __index = OPDSBrowser })

    local seen, visited, downloads = {}, {}, {}
    local want = {}
    for _, t in ipairs(step.want or {}) do want[t] = true end

    -- Follows catalogue links breadth first, at most max_feeds feeds.
    local queue, feeds = { step.url }, 0
    while #queue > 0 and feeds < (step.max_feeds or 20) do
        local url = table.remove(queue, 1)
        if not visited[url] then
            visited[url] = true
            feeds = feeds + 1
            local items = browser:genItemTableFromURL(url)
            if #items == 0 and feeds == 1 then fail("The catalogue at " .. url .. " has no entries") end
            for _, item in ipairs(items) do
                if item.acquisitions and #item.acquisitions > 0 then
                    local title = item.title or item.text
                    seen[title] = true
                    if want[title] and not downloads[title] then
                        local acq
                        for _, a in ipairs(item.acquisitions) do
                            if a.href and (a.type or ""):find("epub") then acq = a break end
                        end
                        if not acq then fail("No EPUB link for " .. title) end
                        -- Named the way KOReader names downloads by default: "Author - Title.epub".
                        local filetype = OPDSBrowser.getFiletype(acq)
                        if not filetype then fail("KOReader does not know the type of " .. acq.href) end
                        local filename = browser:getFileName(item) .. "." .. filetype:lower()
                        local server_name = browser:getServerFileName(acq.href, filetype)
                        local path = step.dir .. "/" .. util.getSafeFilename(filename, step.dir)
                        if not browser:downloadFile(path, acq.href, step.username, step.password) then
                            fail("Downloading " .. title .. " from " .. acq.href .. " failed")
                        end
                        downloads[title] = { title = title, path = path, href = acq.href, server_name = server_name, author = item.author, type = acq.type }
                    end
                elseif item.url then
                    table.insert(queue, item.url)
                end
            end
            if items.hrefs and items.hrefs.next then table.insert(queue, items.hrefs.next) end
        end
    end
    local titles = {}
    for t in pairs(seen) do table.insert(titles, t) end
    table.sort(titles)
    local list = {}
    for _, d in pairs(downloads) do table.insert(list, d) end
    return { titles = titles, downloads = list, feeds = feeds, search_url = browser.search_url }
end

-- ------------------------------------------------------------------ reading

local function report(ui)
    local doc = ui.document
    local out = {
        digest = ui.doc_settings:readSetting("partial_md5_checksum"),
        pages = doc:getPageCount(),
        title = ui.doc_props and ui.doc_props.display_title,
    }
    if ui.kosync then
        out.percent = ui.kosync:getLastPercent()
        out.progress = ui.kosync:getLastProgress()
    end
    if not doc.info.has_pages then
        out.xpointer = doc:getXPointer()
    end
    return out
end

local actions = {}

function actions.login(ui, a)
    ui.kosync.settings.custom_server = a.server
    ui.kosync:doLogin(a.username, a.password)
    return { logged_in = ui.kosync.settings.userkey ~= nil }
end

function actions.settings(ui, a)
    for k, v in pairs(a.values) do ui.kosync.settings[k] = v end
    return {}
end

function actions.biblionox(ui, a)
    local s = ui.biblionox.settings
    s:saveSetting("server", a.server)
    s:saveSetting("username", a.username)
    s:saveSetting("userkey", require("ffi/sha2").md5(a.password))
    s:flush()
    return { configured = ui.biblionox:configured() }
end

function actions.goto_percent(ui, a)
    ui:handleEvent(Event:new("GotoPercent", a.value))
    return {}
end

function actions.push(ui)
    ui.kosync:updateProgress(false, true)
    return {}
end

function actions.pull(ui)
    ui.kosync:getProgress(false, true)
    return {}
end

function actions.biblionox_pull(ui)
    ui.biblionox:pullPosition()
    return {}
end

function actions.biblionox_status(ui, a)
    ui.biblionox:setStatus(a.status)
    return {}
end

function actions.report(ui)
    return report(ui)
end

local function open(step)
    local DocumentRegistry = require("document/documentregistry")
    local ReaderUI = require("apps/reader/readerui")
    local document = DocumentRegistry:openDocument(step.file)
    if not document then fail("KOReader could not open " .. step.file) end
    local ui = ReaderUI:new{ dimen = Device.screen:getSize(), document = document }
    if not ui.kosync then fail("The progress sync plugin did not load") end
    local results = {}
    for _, a in ipairs(step.actions or {}) do
        local fn = actions[a.op]
        if not fn then fail("Unknown action " .. tostring(a.op)) end
        local ok, res = pcall(fn, ui, a)
        if not ok then fail(a.op .. ": " .. tostring(res)) end
        res.op = a.op
        table.insert(results, res)
    end
    ui:onClose()
    return { actions = results }
end

-- ------------------------------------------------------------------ main

local out = { steps = {} }
for _, step in ipairs(steps.steps) do
    local ok, res
    if step.op == "opds" then
        ok, res = pcall(opds, step)
    elseif step.op == "open" then
        ok, res = pcall(open, step)
    else
        fail("Unknown step " .. tostring(step.op))
    end
    if not ok then fail(step.op .. ": " .. tostring(res)) end
    table.insert(out.steps, res)
end
G_reader_settings:flush()
out.messages = messages
print("KO_RESULT " .. json.encode(out))
os.exit(0)
