@testable import ModifierSyncCore
import Testing

@Test
func sharingStartsEnabledWithEveryModifierLinked() {
  let preferences = SyncPreferences()

  #expect(preferences.isEnabled)
  #expect(preferences.linkedModifiers == Set(Modifier.allCases))
  #expect(preferences.isLinked(.function))
}

@Test
func functionKeySyncStartsEnabled() {
  #expect(SyncPreferences().syncFunctionKeys)
}

@Test
func functionKeySyncCanBeDisabledWithoutChangingModifierLinks() {
  var preferences = SyncPreferences()
  preferences.setSyncFunctionKeys(false)

  #expect(!preferences.syncFunctionKeys)
  #expect(preferences.linkedModifiers == Set(Modifier.allCases))
}

@Test
func functionKeySyncCanBeReenabled() {
  var preferences = SyncPreferences(syncFunctionKeys: false)
  preferences.setSyncFunctionKeys(true)

  #expect(preferences.syncFunctionKeys)
}

@Test
func unlinkingOneModifierLeavesTheOthersAlone() {
  var preferences = SyncPreferences()
  preferences.setLinked(.control, false)

  #expect(!preferences.isLinked(.control))
  #expect(preferences.isLinked(.shift))
  #expect(preferences.linkedModifiers.count == Modifier.allCases.count - 1)
}

@Test
func linkingAModifierTwiceIsIdempotent() {
  var preferences = SyncPreferences(linkedModifiers: [])
  preferences.setLinked(.option, true)
  preferences.setLinked(.option, true)

  #expect(preferences.linkedModifiers == [.option])
}

@Test
func unlinkingAModifierTwiceIsIdempotent() {
  var preferences = SyncPreferences(linkedModifiers: [.command])
  preferences.setLinked(.command, false)
  preferences.setLinked(.command, false)

  #expect(preferences.linkedModifiers.isEmpty)
}
