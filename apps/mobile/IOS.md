## Optional guest XCTest extension — source staged, native run pending

The existing optional PR759 job is rebound to accepted native106 source. Its generated project gets one temporary UI-testing target and a separate GuestUI scheme after the existing unsigned app compile. One own fresh Simulator runs ordinary E Skip → manual Moscow → settled Games → Players keyboard/reset → guest Profile/Help → About. About is compared with the compiled CFBundleShortVersionString and CFBundleVersion; Android counter106 is not assumed to be the iOS build.

This source change does not establish a successful Mac XCTest run or signed/physical iOS acceptance. It keeps the standard macos26/Xcode26.4.1 job at90minutes, one2400s app compile, one600s UI test, no retry/signing fallback/account/provider/private writes. Selected public PNGs (at most8), bounded hierarchy and the actual result are retained; the full xcresult/app/Pods are excluded. Existing startup crash/error diagnostics and own Simulator shutdown/delete exit records remain. The optional postdelete inventory check is omitted; nominal configured command budgets total5280s within5400s, with limited overhead/cleanup margin and no wall-time guarantee.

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

## Optional hosted unsigned Simulator smoke · 2026-12-11

Source-only preparation adds one optional GitHub standard-hosted macos-26 job for a public, same-repository PR from exactly automation/ios-simulator-522 to dev. It uses installed Xcode26.4.1/iOS26.4, pinned Node24.21.0/pnpm10.18.0 and the existing SDK58 dependencies. Existing Product CI seven jobs and DEV/PROD workflows remain unchanged; this job is not a new required check. Source QA and Root publication precede the first execution.

The immutable product baseline is C105 32290260b1817b68397935d98e2a4a2636518c1e; the job checks its tree, exact four workflow/helper/doc changes and unchanged package/lock/app-config payload before installing dependencies. The final workflow commit/head is compared independently by Root, QA and official PR/run metadata; no self-referential final-SHA placeholder is used. App code, native configuration, Android counter105 and iOS buildNumber are unchanged.

One temporary source copy runs Expo prebuild, one Pods install, then one Release iphonesimulator arm64 build with -jobs2, signing disabled and empty Team. One owned ephemeral iPhone17 Simulator is created, booted, installed and launched without account or authentication actions. Startup PID/process evidence, app-specific errors/crash data and a screenshot after12seconds are captured. A successful launch command alone is not rendered UI PASS: the screenshot still requires independent visual review.

The job has a90-minute cap, no matrix/retry/paid larger-runner fallback or persistent cache. Resource inventories precede dependencies, Pods and compilation; free disk must be at least10GiB initially and6GiB before compilation. Missing tools/runtime, resource shortage, compile/launch failure or crash is retained as a real bounded FAIL. Finally it shuts down/deletes only its own Simulator and removes its own generated source/Pods/DerivedData directory.

The public artifact contains only allowlisted source/build metadata, Pod lock, bounded logs, startup screenshot/selected crash and result receipt; compressed evidence stays below100MiB with3-day retention. It excludes the app bundle, Pods, DerivedData, environment and Keychain dumps. **No actual hosted execution, iOS compile/startup PASS, physical iPhone signing/install, AASA association, login, APNs, store or OTA acceptance is claimed by this source checkpoint.** Existing external device/signing and full native parity requirements above remain open.
