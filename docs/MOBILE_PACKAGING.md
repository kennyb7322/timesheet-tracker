# Mobile packaging

**Status, stated plainly: no native app has been built from this repository.** There is no Apple or Google developer account behind it, no signing key, and nothing has been submitted to any store. What exists today is a **progressive web app (PWA) that installs on iPhone and Android**, plus a Capacitor configuration (`mobile/capacitor.config.json`) that is the starting point for store builds. This page explains each route, what it needs, and what the stores will look at. Store rules change often: check the current Apple and Google documents before you commit money or time.

Contents: [What works today](#what-works-today-the-pwa) · [Choosing a route](#choosing-a-route) · [Route A: Capacitor](#route-a-capacitor-ios-and-android) · [Route B: Bubblewrap / TWA](#route-b-bubblewrap-and-trusted-web-activity-android-only) · [assetlinks.json](#digital-asset-links-assetlinksjson) · [Accounts, signing, review](#accounts-signing-and-review) · [Before you submit](#before-you-submit)

## What works today: the PWA

The site at `https://rideshareb.youseesolutions.com` is installable:

- **iPhone / iPad**: Safari, Share, **Add to Home Screen**. **Android**: Chrome, **Install app**. Desktop Chrome and Edge show an install icon. Step by step with the user's wording is in [USER_GUIDE.md](USER_GUIDE.md#install-on-your-phone).
- What you get: its own icon (`manifest.webmanifest` with 192 and 512 px icons, a maskable icon, and an Apple touch icon), a standalone window with no browser bars, theme colours, shortcuts on Android (**Book a ride**, **Send a delivery**), and an offline app shell from the service worker (data always comes from the network; the API is never cached).
- What a PWA cannot do well: it has no store listing or store search; on iPhone it cannot run in the background, so a **driver's location heartbeat stops when the screen locks or the app is backgrounded** (the app sends it while it is open and visible); iPhone Safari may clear storage of sites that are not used for a while (installed apps are treated more kindly), which would sign the user out.

None of those limits is fixed by simply wrapping the site in a native shell. Background location for drivers, for example, needs a native plugin, background-location permission strings, and a justification during store review.

## Choosing a route

| | PWA (today) | Capacitor (iOS and Android) | Bubblewrap / TWA (Android) |
|---|-------------|-----------------------------|-----------------------------|
| In app stores | no | App Store and Google Play | Google Play |
| What runs | the site in the browser | the site in the system web view inside a native app | the site in Chrome, full screen, as an Android app |
| Needs | nothing | a Mac with Xcode (iOS), Android Studio and JDK (Android), developer accounts | Node, JDK 17 and the Android command-line tools (Bubblewrap can fetch them), a Play developer account |
| Native features (push, background location, camera plugins) | no | yes, through plugins | no (web APIs only) |
| Updates | instant | instant for the web part; native changes need a store release | instant |
| App Review risk | none | highest for iOS: a bare wrapper of a website can be refused for minimal functionality | low on Play for a working PWA |

A reasonable order: keep the PWA, then publish an **Android TWA** (cheapest store presence), and only add **Capacitor** when you have native features that justify an iOS app (push notifications, background location for drivers, native share, haptics).

## Route A: Capacitor (iOS and Android)

`mobile/capacitor.config.json` is already in the repository:

| Key | Value | Why |
|-----|-------|-----|
| `appId` | `com.youseesolutions.rideshareb` | The bundle id (iOS) and application id (Android). **It cannot be changed after you publish.** Reverse-DNS of a domain you control. |
| `appName` | `RideshareB` | Name under the icon. |
| `webDir` | `../dist-hostinger` | The built site (run `python3 tools/build_hostinger.py` first). Capacitor requires a web folder to exist. |
| `server.url` | `https://rideshareb.youseesolutions.com` | Makes the app load the live site instead of the bundled copy. See the caveat below. |
| `server.cleartext` | `false` | HTTPS only. |
| `server.allowNavigation` | the site's host | Navigations to other hosts open outside the app. |
| `ios.contentInset`, `ios.backgroundColor`, `android.backgroundColor`, `android.allowMixedContent` | `always`, `#0A0E14`, `#0A0E14`, `false` | Safe-area handling, the dark brand colour while loading, no mixed content. |

**Why `server.url` is set, and the catch.** The app calls the API with relative paths (`/api/...`), which only works when the page is served from the site's own origin. A bundled copy would run on `capacitor://localhost` (iOS) or `https://localhost` (Android) and its API calls would go nowhere; fixing that needs an API base URL setting in the frontend and CORS support in the server, which this project deliberately does not have (one origin, no CORS). Capacitor's documentation treats `server.url` mainly as a development feature, and Apple may reject an app whose only content is a remote website (App Review "minimum functionality" guideline), so an iOS release needs real native value on top. Treat the file as a base, not as proof that a store build would be accepted.

**Steps** (in a clone of this repository):

```bash
python3 tools/build_hostinger.py                  # creates dist-hostinger/ (webDir)
cd mobile
npm init -y
npm install @capacitor/core @capacitor/cli @capacitor/ios @capacitor/android
npx cap add ios                                    # needs macOS and Xcode
npx cap add android                                # needs Android Studio and a JDK
npx cap sync                                       # copies webDir and config into both native projects
npx cap open ios                                   # Xcode: set Team, signing, version, then Product > Archive
npx cap open android                               # Android Studio: Build > Generate Signed Bundle (AAB)
```

Notes:
- `cap sync` copies the whole `webDir` into the app, **including the `api/` PHP sources** (no secrets, but not needed in an app). For a clean build, copy the folder without `api/` (`rsync -a --exclude api dist-hostinger/ mobile/www/`) and set `webDir` to `www`.
- Icons and splash screens: generate the native sets from a single 1024 x 1024 source (for example with `@capacitor/assets`); the web icons in `frontend/public/icons/` are 192, 512 and maskable 512 only.
- iOS needs usage descriptions in `Info.plist` for what the app asks for (location when in use; camera for proof photos); Android needs `ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION` and `CAMERA` in the manifest. Say in plain words why.
- Commit `mobile/ios` and `mobile/android` once generated; never commit keystores, certificates or provisioning profiles (`mobile/.gitignore` already excludes them).

## Route B: Bubblewrap and Trusted Web Activity (Android only)

A Trusted Web Activity opens your PWA full screen in Chrome with no address bar, once Google can verify that you own both the site and the app. The web content stays on the server.

```bash
npm install -g @bubblewrap/cli
mkdir rideshareb-twa && cd rideshareb-twa
bubblewrap init --manifest=https://rideshareb.youseesolutions.com/manifest.webmanifest
#   package id: com.youseesolutions.rideshareb   name: RideshareB   start URL: /
#   it offers to create a signing key: keep the .keystore and its passwords safe and OUT of git
bubblewrap build                                   # app-release-bundle.aab (upload to Play) and a signed APK for testing
bubblewrap fingerprint list                        # SHA-256 fingerprint(s) of the signing key
```

Requirements the site already meets: HTTPS, a valid web manifest with 192 and 512 px icons and a maskable icon, a service worker with a fetch handler, `start_url` and `scope` of `/`. After `bubblewrap build`, install the APK on a phone with `bubblewrap install` and confirm the address bar is gone; if it shows, the asset-links file below is not being found.

PWABuilder (pwabuilder.com) can generate the same Android package, and an iOS project, from the manifest URL. It is a third-party service; the output is the same kind of artefact as above.

## Digital Asset Links: `assetlinks.json`

The browser trusts a TWA only if the site publishes a file that names your app and your signing certificate:

`https://rideshareb.youseesolutions.com/.well-known/assetlinks.json`

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.youseesolutions.rideshareb",
      "sha256_cert_fingerprints": ["AA:BB:...:FF   <- the SHA-256 of YOUR signing certificate"]
    }
  }
]
```

- Which fingerprint: if you use **Play App Signing** (the default for new apps), Google re-signs the app, so use the **app signing key** SHA-256 from Play Console (Release, Setup, App signing). You may list your upload key's fingerprint as well (second entry) while testing with a locally signed APK.
- The file must answer **HTTP 200 with `Content-Type: application/json`, over HTTPS, with no redirect**. This repository's `.htaccess` does not block `.well-known/`.
- To publish it with the next build, save the file as `mobile/assetlinks.json` (it contains only public information) and run `python3 tools/build_hostinger.py`: the build copies it to `dist-hostinger/.well-known/assetlinks.json`. Then upload that file to the site and check it with `curl -si https://rideshareb.youseesolutions.com/.well-known/assetlinks.json`. The repository does not contain a file with placeholder fingerprints on purpose.
- Google offers a validator at `digitalassetlinks.googleapis.com` (a statement-list request for your site and relation) if the app still shows the address bar.
- iOS has an equivalent for universal links (`apple-app-site-association`), which only matters if you add deep links to a native iOS app; it is not needed for the current design.

## Accounts, signing and review

**Apple (App Store)**
- Apple Developer Program membership (paid yearly; an organisation account needs a D-U-N-S number and takes longer than an individual one).
- Register the App ID `com.youseesolutions.rideshareb`, create a distribution certificate and provisioning profile (Xcode can manage these automatically), build an archive in Xcode, upload to App Store Connect, test with TestFlight, then submit for App Review.
- Metadata: name, subtitle, description, keywords, support URL, **privacy policy URL**, the privacy "nutrition label" answers (account info, location while using, photos or camera for proof, contact info), age rating, screenshots in the required sizes, a 1024 x 1024 icon without transparency, and **review credentials** (in demo mode the **Demo as rider** and **Demo as driver** buttons need none, but say so in the review notes).
- Guidelines that matter here: an app must be complete, not a demo or beta (**a proof of concept in demo mode is likely to be refused**, so submit a build that runs live or is clearly a finished product); it must offer more than a repackaged website; apps with accounts must let users **delete the account inside the app** (RideshareB does: Account, Delete account); real-world services such as rides and deliveries are generally paid outside Apple's in-app purchase system, but confirm the current wording; transport and delivery apps may be asked about licensing, insurance and driver vetting.

**Google (Play Store)**
- A Play Console developer account (one-time fee, identity verification; organisations also verify the business). New personal accounts have been required to run a closed test with a minimum number of testers for a minimum period before production access: check the current rule.
- Create the app, enable Play App Signing, upload the `.aab` to an internal or closed test track first, complete the **Data safety** form, content rating questionnaire, target audience, and the privacy policy URL, then promote to production. The target API level must meet Google's current requirement.
- For a TWA, the asset-links file must match the signing certificate Play uses (see above).

**Signing keys**: losing the Android upload key is recoverable with Play App Signing; losing an iOS certificate is recoverable through Apple. Either way, keep keystores and their passwords in a password manager and an offline backup, never in the repository.

## Before you submit

1. Take the site live properly: demo mode off, real payment configuration verified, privacy policy and terms replaced for the live service ([DEPLOY.md](DEPLOY.md#from-demo-to-live-payments), [SECURITY.md](SECURITY.md#before-real-money)).
2. Decide who is the publisher (a legal entity or an individual) and set up the developer accounts in that name.
3. Prepare store assets: icon master 1024 x 1024, screenshots at the sizes each store lists, short and long descriptions, feature graphic for Google Play, support email and URL.
4. Test on real devices (an old Android phone, a small and a large iPhone) and re-run the accessibility checks (44 px targets, contrast, reduced motion).
5. Plan for reviewers: a working demo path or test accounts, and notes on the three movement types, the PIN hand-off and where location and camera are used.
