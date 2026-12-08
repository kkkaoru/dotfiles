.PHONY: build bundle coverage format install lint open release restart status test uninstall verify

PRODUCT = modifier-sync
APP_NAME = Modifier Sync
RELEASE_BINARY = .build/release/$(PRODUCT)
APP_BUNDLE = .build/app/$(APP_NAME).app
APP_EXECUTABLE = $(APP_BUNDLE)/Contents/MacOS/$(PRODUCT)
APP_INFO = Resources/Info.plist
INSTALL_BUNDLE = $(HOME)/Applications/$(APP_NAME).app
INSTALL_EXECUTABLE = $(INSTALL_BUNDLE)/Contents/MacOS/$(PRODUCT)
INSTALL_BINARY = $(HOME)/.local/bin/$(PRODUCT)
LAUNCH_AGENT_LABEL = com.kkkaoru.modifier-sync
LAUNCH_AGENT_TEMPLATE = launchd/$(LAUNCH_AGENT_LABEL).plist.in
INSTALL_PLIST = $(HOME)/Library/LaunchAgents/$(LAUNCH_AGENT_LABEL).plist
LAUNCH_DOMAIN = gui/$(shell id -u)
RELEASE_FLAGS = -O -whole-module-optimization
SWIFTC_STRICT_FLAGS = -warnings-as-errors -strict-concurrency=complete -warn-concurrency -warn-implicit-overrides -warn-soft-deprecated
SWIFTPM_STRICT_FLAGS = $(foreach flag,$(SWIFTC_STRICT_FLAGS),-Xswiftc $(flag))
SWIFTPM_RELEASE_FLAGS = $(foreach flag,$(RELEASE_FLAGS),-Xswiftc $(flag))
SWIFT_TOOLCHAIN_LIB = $(abspath $(dir $(shell xcrun --find swift))/../lib)
SWIFTLINT = DYLD_FRAMEWORK_PATH="$(SWIFT_TOOLCHAIN_LIB)" swiftlint

build:
	swift build --product $(PRODUCT) $(SWIFTPM_STRICT_FLAGS)

format:
	swift format --configuration .swift-format --in-place --recursive Package.swift Sources Tests

bundle: release
	rm -rf "$(APP_BUNDLE)"
	mkdir -p "$(APP_BUNDLE)/Contents/MacOS"
	install -m 755 "$(RELEASE_BINARY)" "$(APP_EXECUTABLE)"
	install -m 644 "$(APP_INFO)" "$(APP_BUNDLE)/Contents/Info.plist"
	plutil -lint "$(APP_BUNDLE)/Contents/Info.plist"
	codesign --force --sign - --identifier $(LAUNCH_AGENT_LABEL) \
		--requirements '=designated => identifier "$(LAUNCH_AGENT_LABEL)"' "$(APP_BUNDLE)"
	codesign --verify --strict "$(APP_BUNDLE)"

install: bundle
	mkdir -p "$(dir $(INSTALL_BINARY))" "$(dir $(INSTALL_PLIST))" "$(HOME)/Library/Logs" "$(HOME)/Applications"
	rm -rf "$(INSTALL_BUNDLE)"
	ditto "$(APP_BUNDLE)" "$(INSTALL_BUNDLE)"
	codesign --verify --strict "$(INSTALL_BUNDLE)"
	rm -f "$(INSTALL_BINARY)"
	ln -s "$(INSTALL_EXECUTABLE)" "$(INSTALL_BINARY)"
	sed \
		-e 's|@EXECUTABLE@|$(INSTALL_EXECUTABLE)|g' \
		-e 's|@HOME@|$(HOME)|g' \
		-e 's|@LAUNCHD_LOG@|$(HOME)/Library/Logs/com.kkkaoru.modifier-sync.launchd.log|g' \
		"$(LAUNCH_AGENT_TEMPLATE)" > "$(INSTALL_PLIST)"
	plutil -lint "$(INSTALL_PLIST)"
	touch "$(HOME)/Library/Logs/com.kkkaoru.modifier-sync.launchd.log"
	chmod 600 "$(HOME)/Library/Logs/com.kkkaoru.modifier-sync.launchd.log"
	launchctl bootout "$(LAUNCH_DOMAIN)/$(LAUNCH_AGENT_LABEL)" 2>/dev/null || true
	launchctl enable "$(LAUNCH_DOMAIN)/$(LAUNCH_AGENT_LABEL)"
	launchctl bootstrap "$(LAUNCH_DOMAIN)" "$(INSTALL_PLIST)"
	launchctl print "$(LAUNCH_DOMAIN)/$(LAUNCH_AGENT_LABEL)"

lint:
	swift format lint --configuration .swift-format --strict --recursive Package.swift Sources Tests
	$(SWIFTLINT) lint --strict --config .swiftlint.yml
	swift build --product $(PRODUCT) $(SWIFTPM_STRICT_FLAGS)
	plutil -lint "$(APP_INFO)"
	plutil -lint "$(LAUNCH_AGENT_TEMPLATE)"

release:
	swift build -c release --product $(PRODUCT) $(SWIFTPM_STRICT_FLAGS) $(SWIFTPM_RELEASE_FLAGS)

restart:
	launchctl kickstart -k "$(LAUNCH_DOMAIN)/$(LAUNCH_AGENT_LABEL)"

status:
	launchctl print "$(LAUNCH_DOMAIN)/$(LAUNCH_AGENT_LABEL)"

test:
	swift test $(SWIFTPM_STRICT_FLAGS)

coverage:
	./coverage.sh

open: bundle
	open "$(APP_BUNDLE)"

uninstall:
	launchctl bootout "$(LAUNCH_DOMAIN)/$(LAUNCH_AGENT_LABEL)" 2>/dev/null || true
	rm -f "$(INSTALL_PLIST)" "$(INSTALL_BINARY)"
	rm -rf "$(INSTALL_BUNDLE)"

verify: lint test coverage bundle
