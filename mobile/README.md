# cipher — Android app

A thin WebView wrapper around the cipherManager **web server** running on your
PC. All data and job execution live on the PC; the phone is just a client, so
the PC must be reachable (same LAN, or via Tailscale/VPN).

## One-time: start the server on the PC

Run the web server bound to the LAN (not just localhost) so the phone can reach it:

```
npm run web -- --host 0.0.0.0
```

With the installed app, run the `serve.exe` beside it with `--host 0.0.0.0 --port 4600`. Stop the server in Settings first, because both use port 4600.

Get the pairing URL from Settings → Phone & remote in the desktop app. It contains an access token: keep it private and paste the complete URL into the phone. On your home network without Tailscale, replace `localhost` in the link with the PC's network address. The server does not print the token. It embeds the frontend, so run `npm run web` again when that changes.

## Build the APK

Requires a JDK 17 and the Android SDK (platform 36, build-tools 35). Run these lines in the Command Prompt, not in PowerShell:

```
cd mobile/android
rem JAVA_HOME must point at a real JDK (not the PATH shim):
rem   set JAVA_HOME=C:\Program Files\Java\jdk-17
rem   set ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk
gradlew.bat :app:assembleRelease
```

Output: `app/build/outputs/apk/release/app-release.apk` (debug-signed, so it
installs without a keystore).

## Install

Sideload: copy the APK to the phone and open it (allow "install unknown apps"),
or with the phone plugged in and USB debugging on:

```
adb install -r app/build/outputs/apk/release/app-release.apk
```

On first launch it asks for the server URL — paste the tokenized URL from above.
The **☰** button in the bottom-right corner opens the menu (change the URL,
reload, pair a widget, exit); the phone's Back button at the top level opens the
same thing.

### Google Play (internal testing)

```
gradlew.bat -Pplay=C:\path\to\upload.properties :app:bundleRelease
```

Output: `app/build/outputs/bundle/release/app-release.aab`, signed with your
own upload key (alias `upload`). The `.properties` file holds `password=`, and the
key is the `.jks` file of the same name beside it; neither belongs in the repo. Raise `versionCode` for
every upload. Google signs what testers get with its own key, so moving between
the sideloaded APK and the Play version needs one uninstall.

## Remote access from anywhere

Use a private VPN and HTTPS for access away from home. Keep bearer-token authentication enabled for LAN or proxy access: bind the server to your private interface, then pair using Settings. Limit inbound access with the Windows firewall. The default loopback server asks for the access token when a request names another host or carries a header that proxies add, such as `X-Forwarded-For`. Some proxies, nginx among them, add none unless you set it, and plain port forwards never do. Point those at the relay port (4601), which always asks for the token. Pairing glasses or a widget is the exception: on port 4600 it needs no token, only your approval in Settings, so a proxy that strangers can reach belongs on port 4601 too. Don't put a second login (HTTP Basic) in front of the PC's address: the app and its widgets can't answer it.

HTTPS is also required for browser voice input. Consult your VPN or reverse proxy documentation for setup; do not expose this service directly to the internet.

### Without a VPN: the server relay

If you have a server with SSH and nginx 1.19.3 or newer, the phone can reach the PC through it with no VPN app:

1. Point a hostname at the server and install `mobile/nginx-relay.conf` there as an nginx site (set `server_name`), then run `certbot --nginx -d <hostname>`.
2. In the desktop app, Settings → Phone & remote: set the SSH host under Publishing, enter `https://<hostname>` as the relay address, and tick **Connect from anywhere without Tailscale**.
3. Pair the phone with the URL the card now shows.

The desktop app holds a reverse SSH tunnel to the server while it runs; nginx forwards the hostname into it. The tunnel lands on a second port of the web server (4601) that demands the access token on every request, whatever the Host header says, or, for the read-only widget and glasses pages, the token of a device you paired. Revoke those in Settings → Connections → Even G2 glasses. So nothing on the server can use the tunnel without a token. The server does see the token in every request it forwards, so use only a server you control and keep it updated. The hostname is public, so treat the pairing URL like a password. With the PC or the app off the relay answers 502 and the phone falls back to the cloud snapshot.

## PC off? Cloud snapshot fallback

When the PC is unreachable, the app automatically loads the read-only cloud
snapshot URL you explicitly configure (for example https://snapshot.example.com/) and
asks for its basic-auth credentials once. When the app resumes and the PC
answers again, it switches back to the live server on its own. Both moves are
also in the ☰ menu ("Open cloud snapshot" / "Try live server"), and the
snapshot URL is editable there too.

## Home-screen widgets

Two widgets, both reading the PC's read-only G2 facade:

- **Next up** — countdown to the next meeting. It ticks locally, so it stays
  correct with no network once it has fetched.
- **Today** — your next meeting (with a countdown in its last hour and a Join
  button when the invite has a link), the rest of today's meetings, and the
  tasks that are overdue or due today. Tap the top line to refresh, a meeting
  to open the Deck, a task to open it in Asana, and the buttons to jump into
  the app or run a skill. A taller widget shows more rows.

One-time: open the app, tap the **☰** button (bottom-right, over the page — or
press Back at the top level, which opens the same menu), choose **Pair widget**,
and approve the 6-digit code in cipherManager Settings → Connections → Even G2 glasses. That card is
shared with the glasses, so pairing a widget does not pair G2 and vice versa;
each shows up as its own client, the widget as "Android widget".

Choose which skill the button runs with **Widget skill** in the same menu, or
tap the widget's "Pick skill" label, which opens the same picker. The button
stays disabled while Acting mode is off, and a tap re-checks that setting on the
PC before it runs anything, so turning Acting mode off takes effect immediately
rather than at the next refresh. Revoke a paired widget from the same Settings
panel — the widgets notice on their next refresh and go back to asking to be
paired, rather than sitting on data they can no longer fetch.

Widgets refresh every 30 minutes (Android's floor), when you tap the header, and
whenever the app is opened. Between refreshes Today repaints itself from its
cache when a meeting starts or ends. When the PC is unreachable it keeps the
last agenda, turns the sync time amber after an hour, and after a day shows
only how long ago it last synced rather than old meetings.

## Calendar in the phone's calendar app

**☰ → Turn on calendar sync** adds a read-only "CipherManager" calendar to the
phone, which the phone's calendar app can show. Tick it in that app's own list.
It reads only a feed written by cipherManager's own calendar exporter, which is
not part of this source, and refuses any other feed.

The app asks the PC for the feed's address once, then reads the feed straight
from where the exporter uploads it, so it keeps working with the PC off. It syncs
about every 15 minutes (Android's floor; battery saving can stretch it) and when
the app is opened. If the feed can't be read, the events already there stay.
The same menu item
then shows the last sync, with **Sync now** and **Turn off**, which removes the
calendar.

## Known limits

- **Voice input** needs a secure context (HTTPS); it won't work over plain
  `http://` LAN. Everything else (deck, briefs, running skills) works.
