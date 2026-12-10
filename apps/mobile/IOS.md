# GoBadminton DEV на iPhone (iOS)

Статус: конфигурация Expo (I1), навигация назад (I2), шрифты (I3), экраны/Modal (I4), медиа HEIC (I5), вход (I6) и polish (I7) в исходниках. iOS-сборка, подпись, установка на устройство и вход на устройстве **NOT_TESTED**. Android-конфигурация (`expo.android`, `versionCode`) не менялась этими шагами.

## Подтверждённая generation-граница · 2026-12-10

На source98 `6a73d850e77242f0bbc8a6c9935e1977b304d3db` фактически выполнены [CNG prebuild без установки и RN/Expo autolinking](https://github.com/anpavel84-afk/gobadminton-clean/issues/522#issuecomment-7589191550): **11/11 configuration checks PASS**. Это генерация Xcode-конфигурации, не CocoaPods/Xcode compile, signed binary, effective binary MinimumOSVersion, AASA/device association или login на iPhone. Ранее принятые 179 source-проверок и typecheck сохранены, не повторялись.

Native99 меняет auth JS/API и Android counter; iOS configuration, зависимости и native modules byteexact к этой generation-границе. Результат CNG переиспользуется в этих пределах; новые iOS reauth guard/coordinator проверки входят в source99, но не доказывают работу системного браузера/Keychain на устройстве. AASA publication, owned account/build/signing access и реальная проверка iOS ≥17.4 остаются открытыми.

## Что настроено

- `app.json` → `expo.ios`: `bundleIdentifier` `ru.gobadminton.mobile.dev` (без изменений), `supportsTablet: false`, `associatedDomains` `applinks:dev.gobadminton.ru` и `webcredentials:dev.gobadminton.ru`, `infoPlist.ITSAppUsesNonExemptEncryption: false`. `buildNumber` не задан; очередной DEV build counter выделяется доверенным release-процессом в рамках действующего допуска, без отдельного Owner GO на каждое повышение. Доступ к owned Apple account/build/signing остаётся внешним входом.
- `eas.json`: профили `development` (сборка для iOS Simulator) и `preview` (`distribution: internal`), `appVersionSource: local`; без credentials и без `submit`.
- Каталог `ios/` не хранится в Git (CNG): он генерируется при сборке.

## Как собрать и запустить

Вариант 1 — Mac с Xcode (локально):

1. `pnpm install` в корне репозитория.
2. В `apps/mobile`: `npx expo run:ios` — сборка и запуск в iOS Simulator.
3. Для iPhone: подключить устройство, `npx expo run:ios --device`; в Xcode (`ios/*.xcworkspace` → Signing & Capabilities) выбрать Team. Associated Domains требует платного аккаунта.

Вариант 2 — EAS Build (облако Expo, нужен аккаунт Expo):

- Simulator: `eas build --platform ios --profile development`.
- iPhone (ad hoc): `eas build --platform ios --profile preview`; устройство регистрируется через `eas device:create`. Credentials EAS запросит интерактивно — в Git их не добавлять.

## Что должен предоставить Owner

1. Apple Developer Program (платный аккаунт) и **Team ID**.
2. Подтверждённый **Application Identifier Prefix** из фактических signed entitlements/provisioning и его соответствие owned Apple Team. Он может отличаться от Team ID; нельзя подставлять Team ID по предположению. Ниже `VERIFIED_APP_IDENTIFIER_PREFIX` — только обозначение проверенного значения, не готовый файл для публикации. AASA должен содержать точный signed `application-identifier` (`<verified prefix>.ru.gobadminton.mobile.dev`).

   ```json
   {
     "applinks": {
       "details": [
         { "appIDs": ["VERIFIED_APP_IDENTIFIER_PREFIX.ru.gobadminton.mobile.dev"], "components": [{ "/": "/auth/native/callback" }, { "/": "/games/*" }, { "/": "/players/*" }] }
       ]
     },
     "webcredentials": { "apps": ["VERIFIED_APP_IDENTIFIER_PREFIX.ru.gobadminton.mobile.dev"] }
   }
   ```

   Для AASA нужен source-файл/ответ по `https://dev.gobadminton.ru/.well-known/apple-app-site-association`: HTTPS 200, `Content-Type: application/json`, без редиректов, с точным callback-path. Последний публичный readback 2026-12-10 дал **404**: одного Apple ID недостаточно, публикация документа/JSON-ответа ещё не реализована. Android `assetlinks.json` этим не затрагивается; текущая заметка не публикует AASA.
   Публичные game/profile HTTPS links требуют включить в AASA те же `/games/*` и `/players/*` рядом с callback; это пример области ассоциации, не разрешение действия. Native parser допускает только bare canonical detail IDs, отвергает query/fragment/encoding/traversal и reserved games create/map/manage, players browse; broad AASA prefix не обходит parser. `VERIFIED_APP_IDENTIFIER_PREFIX` по-прежнему должен прийти из effective signed entitlements. Публикация AASA, HTTPS200 и реальная unforced iOS/Android OS verification/cold/warm device проверка ещё нужны; source/CNG не доказывают их. Если приложение не перехватило ссылку, сохраняется существующая публичная web-страница. Заметка не публикует AASA и не меняет entitlements/buildNumber/SDK.
3. Тестовый iPhone с **iOS ≥ 17.4** для проверки входа.
4. Перед внешним review (TestFlight-external / App Store) — проверить фактически включённые способы входа по [App Review Guideline 4.8](https://developer.apple.com/app-store/review/guidelines/#login-services) (проверено 2026-12-03). Если сторонний/social login создаёт или аутентифицирует основной аккаунт и исключение не применимо, нужен равнозначный способ входа, который собирает только имя и email, позволяет скрыть email при создании аккаунта и не собирает взаимодействия с приложением для рекламы без согласия. Применимость исключений и выполнение всех условий нужно подтвердить отдельно; наличие собственного email-входа само по себе этого не доказывает. Это отдельный gate store review, а не технической готовности внутреннего DEV/ad hoc; новый provider этим шагом не включается.

## Ограничения iOS

- **Переустановка / Keychain:** при отсутствующем или нечитаемом install-marker старый auth envelope удаляется до первого чтения или записи. Ошибка удаления блокирует оба действия и даёт `unverifiable` / `storage`, marker не создаётся; последующий вызов guard может повторить удаление после устранения временной ошибки. Одновременные вызовы разделяют одну попытку, успешная проверка запоминается до конца процесса. Ошибка записи marker после подтверждённого удаления не блокирует доступ: следующий запуск снова удалит сессию. Существующий marker сохраняет аккаунт; вне iOS guard не работает. Повторный `hydrate()` того же coordinator сохраняет результат первой попытки; автоматическое восстановление UI после unlock этим исправлением не добавляется. Реальная переустановка и Keychain на iPhone **NOT_TESTED**.
- **Вход (I6):** HTTPS-callback через `ASWebAuthenticationSession` доступен только на **iOS ≥ 17.4** (`expo-web-browser` 58, `#available(iOS 17.4)` + `preferUniversalLinks: true`). На iOS это уже передаётся из `src/auth.tsx` только в ветке `Platform.OS === 'ios'`; Android по-прежнему вызывает `openAuthSessionAsync` с двумя аргументами. На iOS 16.4–17.3 вход заранее блокируется notice/Alert (`IOS_AUTH_UNSUPPORTED`), `beginLogin` не вызывается.
- **Назад (I2):** аппаратной кнопки «Назад» нет (`BackHandler.ios.js` — заглушка), обработчики `hardwareBackPress` на iOS не вызываются. Внутренние слои (редактирование профиля, story, оверлеи карты, tutorial/info/match в player-browse) закрывает жест swipe-back через `bindIosBack` + `usePreventRemove`; экранные кнопки закрытия сохранены.
- **Экраны (I4):** Modal используют `supportedOrientations={iosModalOrientations}` (на Android `undefined`); pageSheet/formSheet — `IosSheetSafeArea`; поиск игроков — iOS `clearButtonMode` / `returnKeyType="search"`.
- **Медиа (I5):** HEIC/HEIF с iOS picker конвертируется в JPEG перед crop; на Android конвертера нет.
- **Клавиатура в venue-create formSheet (I7):** RN 0.88 `KeyboardAvoidingView` считает overlap по `layout` родителя, а не окна; для formSheet detent `0.9` iOS передаёт `keyboardVerticalOffset` ≈ 10% высоты окна только из sheet-пути. Android `behavior` остаётся `undefined`.
- Только iPhone (`supportsTablet: false`).
