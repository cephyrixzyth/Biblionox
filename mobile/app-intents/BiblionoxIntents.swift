import AppIntents
internal import ExpoAppIntents

// Siri and Shortcuts actions. Each opens the app and hands the request to its JavaScript
// (src/shortcuts.ts), which does the work with the signed-in session. The names passed to
// dispatch are part of saved shortcuts: keep them as they are.

/// Carries on with the audiobook you were last listening to.
struct ResumeListeningIntent: AppIntent {
  static let title: LocalizedStringResource = "Resume Listening"
  static let description = IntentDescription("Carries on with the audiobook you were last listening to.")
  static let openAppWhenRun: Bool = true

  @MainActor
  func perform() async throws -> some IntentResult {
    await AppIntentDispatcher.shared.dispatch(name: "resumeListening")
    return .result()
  }
}

/// Pauses the audiobook that is playing.
struct PauseListeningIntent: AppIntent {
  static let title: LocalizedStringResource = "Pause Listening"
  static let openAppWhenRun: Bool = true

  @MainActor
  func perform() async throws -> some IntentResult {
    await AppIntentDispatcher.shared.dispatch(name: "pauseListening")
    return .result()
  }
}

/// Searches the library, including the words inside books.
struct SearchLibraryIntent: AppIntent {
  static let title: LocalizedStringResource = "Search Library"
  static let description = IntentDescription("Searches titles, authors, series, highlights and the words inside your books.")
  static let openAppWhenRun: Bool = true

  @Parameter(title: "Search for", requestValueDialog: "What should I look for?")
  var query: String

  @MainActor
  func perform() async throws -> some IntentResult {
    let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.isEmpty else { throw $query.needsValueError("What should I look for?") }
    await AppIntentDispatcher.shared.dispatch(name: "searchLibrary", params: ["query": .string(words)])
    return .result()
  }
}

/// Opens the books saved on this device.
struct OpenDownloadsIntent: AppIntent {
  static let title: LocalizedStringResource = "Open Downloads"
  static let openAppWhenRun: Bool = true

  @MainActor
  func perform() async throws -> some IntentResult {
    await AppIntentDispatcher.shared.dispatch(name: "openDownloads")
    return .result()
  }
}

/// Opens the notification list.
struct OpenNotificationsIntent: AppIntent {
  static let title: LocalizedStringResource = "Open Notifications"
  static let openAppWhenRun: Bool = true

  @MainActor
  func perform() async throws -> some IntentResult {
    await AppIntentDispatcher.shared.dispatch(name: "openNotifications")
    return .result()
  }
}

struct BiblionoxShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: ResumeListeningIntent(),
      phrases: ["Resume my book in \(.applicationName)", "Carry on listening in \(.applicationName)", "Resume \(.applicationName)"],
      shortTitle: "Resume Listening",
      systemImageName: "headphones"
    )
    AppShortcut(
      intent: PauseListeningIntent(),
      phrases: ["Pause \(.applicationName)", "Pause my book in \(.applicationName)"],
      shortTitle: "Pause Listening",
      systemImageName: "pause.fill"
    )
    AppShortcut(
      intent: SearchLibraryIntent(),
      phrases: ["Search \(.applicationName)", "Search my library in \(.applicationName)"],
      shortTitle: "Search Library",
      systemImageName: "magnifyingglass"
    )
    AppShortcut(
      intent: OpenDownloadsIntent(),
      phrases: ["Show my downloads in \(.applicationName)"],
      shortTitle: "Downloads",
      systemImageName: "arrow.down.circle"
    )
    AppShortcut(
      intent: OpenNotificationsIntent(),
      phrases: ["Show my \(.applicationName) notifications"],
      shortTitle: "Notifications",
      systemImageName: "bell"
    )
  }
}
