import XCTest

final class GuestRoute: XCTestCase {
    private var app: XCUIApplication!
    private var captures = 0
    private var failureCaptured = false
    private enum RouteFailure: Error { case invalid(String) }

    override func setUpWithError() throws {
        continueAfterFailure = false
        app = XCUIApplication(bundleIdentifier: "ru.gobadminton.mobile.dev")
    }

    override func record(_ issue: XCTIssue) {
        if !failureCaptured {
            failureCaptured = true
            capture("08-failure", hierarchy: true, failure: true)
        }
        super.record(issue)
    }

    private func capture(_ name: String, hierarchy: Bool = false, failure: Bool = false) {
        guard captures < (failure ? 8 : 7) else { return }
        captures += 1
        XCTContext.runActivity(named: name) { activity in
            let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            image.name = name + ".png"
            image.lifetime = .keepAlways
            activity.add(image)
            if hierarchy {
                let tree = XCTAttachment(string: String(app.debugDescription.prefix(65536)))
                tree.name = name + "-hierarchy.txt"
                tree.lifetime = .keepAlways
                activity.add(tree)
            }
        }
    }

    private func wait(_ description: String, seconds: TimeInterval = 30, _ condition: @escaping () -> Bool) throws {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)
        guard XCTWaiter.wait(for: [expectation], timeout: seconds) == .completed else {
            XCTFail("Expected native state: " + description)
            throw RouteFailure.invalid(description)
        }
    }

    private func matches(_ label: String, in scope: XCUIElement? = nil) -> [XCUIElement] {
        (scope ?? app).descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex.filter {
            $0.exists && $0.isEnabled && $0.isHittable && $0.elementType != .staticText
        }
    }

    private func action(_ label: String, in scope: XCUIElement? = nil, seconds: TimeInterval = 15) throws -> XCUIElement {
        try wait(label, seconds: seconds) { self.matches(label, in: scope).count == 1 }
        let found = matches(label, in: scope)
        guard found.count == 1 else { throw RouteFailure.invalid("Ambiguous action: " + label) }
        return found[0]
    }

    private func tap(_ label: String, in scope: XCUIElement? = nil) throws {
        let element = try action(label, in: scope)
        guard element.isHittable && element.isEnabled else { throw RouteFailure.invalid("Action changed: " + label) }
        element.tap()
    }

    private func field(_ label: String) throws -> XCUIElement {
        let query = app.textFields.matching(NSPredicate(format: "label == %@", label))
        try wait(label) { query.count == 1 && query.element(boundBy: 0).isHittable }
        return query.element(boundBy: 0)
    }

    private func text(_ label: String) -> Bool {
        app.staticTexts.matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex.contains { $0.exists }
    }

    private func scroll() throws -> XCUIElement {
        let views = app.scrollViews.allElementsBoundByIndex.filter { $0.exists && $0.isHittable }
        guard views.count == 1 else { XCTFail("One visible native scroll view required"); throw RouteFailure.invalid("Ambiguous scroll") }
        return views[0]
    }

    private func headerMatches(_ label: String) -> [XCUIElement] {
        let views = app.scrollViews.allElementsBoundByIndex.filter { $0.exists && $0.isHittable }
        guard views.count == 1 else { return [] }
        let nested = views[0].descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex.filter {
            $0.exists && $0.isEnabled && $0.isHittable && $0.elementType != .staticText
        }
        return matches(label).filter { candidate in
            !nested.contains { $0.elementType == candidate.elementType && $0.label == candidate.label && $0.frame.equalTo(candidate.frame) }
        }
    }

    private func headerAction(_ label: String, seconds: TimeInterval = 15) throws -> XCUIElement {
        _ = try scroll()
        try wait(label, seconds: seconds) { self.headerMatches(label).count == 1 }
        let found = headerMatches(label)
        guard found.count == 1 else { throw RouteFailure.invalid("Ambiguous action: " + label) }
        return found[0]
    }

    private func tapHeader(_ label: String) throws {
        let element = try headerAction(label)
        guard element.isHittable && element.isEnabled else { throw RouteFailure.invalid("Action changed: " + label) }
        element.tap()
    }

    func testGuestRoute() throws {
        let version = ProcessInfo.processInfo.environment["EXPECTED_NATIVE_VERSION"] ?? ""
        let build = ProcessInfo.processInfo.environment["EXPECTED_NATIVE_BUILD"] ?? ""
        guard !version.isEmpty && !build.isEmpty else { XCTFail("Actual compiled native identity missing"); return }
        app.launch() // Ordinary fresh launch: no launch arguments, URLs or preference injection.
        _ = try action("Пропустить", seconds: 60)
        capture("01-entry", hierarchy: true)
        try tap("Пропустить")
        let city = try field("Название города")
        city.tap()
        city.typeText("Москва")
        try wait("One enabled Moscow result", seconds: 45) {
            let results = self.app.buttons.matching(NSPredicate(format: "label == %@", "Выбрать Москва")).allElementsBoundByIndex
            return results.filter { $0.exists && $0.isEnabled }.count == 1
        }
        // The exact result can exist below the keyboard/viewport. Use the ordinary
        // unique ScrollView; its on-drag policy dismisses the keyboard naturally.
        for attempt in 0..<3 {
            if matches("Выбрать Москва").count == 1 { break }
            try scroll().swipeUp()
            if attempt == 2 { _ = try action("Выбрать Москва") }
        }
        _ = try action("Выбрать Москва")
        capture("02-city")
        try tap("Выбрать Москва")
        try wait("Settled Moscow Games", seconds: 45) {
            let catalogue = self.app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Подробнее: ")).count > 0 || self.text("Пока нет игр") || self.text("По этим условиям игр пока нет")
            return self.text("Игры в Москве.") && catalogue &&
            !self.text("Загружаем игры…") && !self.text("Не удалось загрузить") && !self.text("Сервис временно недоступен") && !self.text("Недоступно")
        }
        capture("03-games")
        let navigation = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Основная навигация"))
        try wait("One main navigation") { navigation.count == 1 }
        // iOS exposes the tablist label and tabs as accessibility siblings.
        try tap("Игроки")
        let name = try field("Имя игрока")
        name.tap()
        name.typeText("UITest522Z")
        try wait("Actual software keyboard") { self.app.keyboards.count == 1 }
        capture("04-keyboard", hierarchy: true)
        for attempt in 0..<3 {
            if app.keyboards.count == 0 && matches("Сбросить фильтры").count == 1 { break }
            try scroll().swipeUp()
            if attempt == 2 { try wait("Keyboard dismissed and Reset visible") { self.app.keyboards.count == 0 && self.matches("Сбросить фильтры").count == 1 } }
        }
        try tap("Сбросить фильтры")
        try wait("Search reset") {
            let query = self.app.textFields.matching(NSPredicate(format: "label == %@", "Имя игрока"))
            guard query.count == 1 else { return false }
            let value = query.element(boundBy: 0).value as? String ?? ""
            return value.isEmpty || value == "Найти игрока"
        }
        capture("05-reset", hierarchy: true)
        try tapHeader("Профиль")
        try wait("Guest Help section") { self.text("Помощь и документы") }
        try tap("Помощь")
        try wait("Help reader") { self.text("Всё начинается с игры") }
        capture("06-help")
        for attempt in 0...6 {
            if matches("О сервисе →").count == 1 { break }
            guard attempt < 6 else { XCTFail("Ordinary About link not reached"); throw RouteFailure.invalid("About link") }
            try scroll().swipeUp()
        }
        try tap("О сервисе →")
        try wait("About actual native version/build") { self.text("GoBadminton DEV · \(version) (\(build))") }
        capture("07-about", hierarchy: true)
    }
}
