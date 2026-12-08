# Modifier Sync

Makes Shift, Control, Option, Command, and Fn behave as one keyboard-wide state
across every keyboard attached to the same Mac. Hold Shift on keyboard A and a
key pressed on keyboard B arrives shifted.

The menu bar app reads raw HID modifier elements from every keyboard with
`IOHIDManager`, keeps a per-device set, and adds the union of those modifiers to
keyboard and mouse events in a `CGEventTap` before applications see them.
Disconnecting a keyboard drops only that keyboard's modifiers.

Fn is read from `flagsChanged` events instead of HID: Apple top-case keyboards
report Fn inside a vendor bitfield, not as a boolean element. When Fn is held on
one keyboard, F1–F12 on another arrive as the printed F-key. If macOS is set to
use the F-row for media keys (the default), the media key event is replaced with
the matching F-key event, so Fn on keyboard A plus F7 on keyboard B arrives as
F7. On the IME conversion keys F6–F10, Fn is not added to the synthetic F-key:
macOS would reinterpret Fn+F7 as a media key, and the Japanese IME ignores that
form. Other F-keys keep Fn so system shortcuts such as Fn+F3 still work. A
plain F6–F10 that already carries Fn from another keyboard has that Fn removed
too, so the IME conversion keys work from either keyboard. The
**Sync F1–F12** toggle controls that behavior and is on by default. It is
independent of the Fn link, so Fn can stay unlinked for ordinary keys while
Fn+F1–F12 still works.

## Menu bar controls

The keyboard icon shows whether sharing is on. Click it to:

- turn sharing on or off;
- turn F1–F12 syncing on or off (on by default);
- turn each linked modifier on or off (Shift, Control, Option, Command, Fn);
- see the attached keyboard count and permission state;
- restart sharing, open the two permission panes, or quit.

The choices are saved in `UserDefaults`, so they survive restarts and are
independent of the dotfiles checkout.

## Requirements

- macOS 14 or newer
- Swift 6.2 or newer for building
- SwiftLint 0.65 or newer for `make lint`

```sh
brew install swiftlint
```

## Install

```sh
make -C tools/modifier-sync install
```

The install builds `Modifier Sync.app` in `~/Applications`, signs it with the
stable identifier `com.kkkaoru.modifier-sync`, links
`~/.local/bin/modifier-sync` to the app executable, renders the LaunchAgent, and
starts the app. `create-symlinks.sh` runs the same install with `--if-needed`, so
a fresh clone gets the app without a separate step.

On first launch the app asks macOS for both permissions itself, which makes it
appear in the two panes without using the `+` button:

1. System Settings > Privacy & Security > Input Monitoring
2. System Settings > Privacy & Security > Accessibility

macOS does not allow an app to grant itself TCC access. Approve the two prompts
once per machine; the grants cannot be copied with the dotfiles checkout. If a
prompt was dismissed, open the menu and choose **Open Input Monitoring…** or
**Open Accessibility…**, add `~/Applications/Modifier Sync.app`, and turn it on.

The code signature uses a stable designated requirement, so rebuilding or
pulling the dotfiles keeps the same TCC identity.

## Commands

```sh
modifier-sync app                  # run the menu bar app (default)
modifier-sync run                  # run the headless daemon
modifier-sync status               # permissions and keyboard count
modifier-sync request-permissions  # ask macOS for both grants
```

`modifier-sync status` prints both permission states and the number of attached
keyboards. The permission values belong to the process that runs the command, so
a terminal may report `denied` while the menu bar app is granted. Use the menu
bar icon or `~/Library/Logs/com.kkkaoru.modifier-sync.launchd.log` for the app's
state.

## Development

```sh
make -C tools/modifier-sync format
make -C tools/modifier-sync lint
make -C tools/modifier-sync test
make -C tools/modifier-sync coverage
make -C tools/modifier-sync bundle
```

`make verify` runs strict formatting, SwiftLint, compiler warnings-as-errors,
tests, the 95% core coverage gate, and the optimized app bundle.

The core target holds the platform-independent state, HID usage mapping, and
preference model and is covered by tests. The HID and event-tap layers require
real keyboards and TCC grants, so verify them manually by holding a modifier on
one keyboard and pressing a key on another.

## Remove

```sh
make -C tools/modifier-sync uninstall
```
