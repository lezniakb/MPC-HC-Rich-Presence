# MPC-HC Discord RPC 2.0

Modern, lightweight Discord Rich Presence for **MPC-HC** and **MPC-BE** on Windows.

---

## 1. Create a Desktop Shortcut (Full App + Auto-Update)

### Automatic (Recommended)
Open a terminal in `D:\MPC-HC Discord` and run:
```powershell
npm run shortcut
```
This creates **MPC-HC Discord RPC.lnk** on your Desktop pointing to `run.bat` (with the custom icon, minimized launcher window, smart 24h `npm update`, and System Tray startup).

To create a shortcut that forces `npm update` on **every** launch instead of once per 24 hours:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/create-shortcut.ps1 -ForceUpdate
```

### Manual (Windows GUI)
1. Right-click an empty spot on your Desktop → **New** → **Shortcut**.
2. Set the location to `"D:\MPC-HC Discord\run.bat"` (append `--force-update` if you want it to update every launch) → **Next** → name it `MPC-HC Discord RPC` → **Finish**.
3. Right-click the shortcut → **Properties**:
   - **Start in**: `"D:\MPC-HC Discord"`
   - **Run**: **Minimized**
   - **Change Icon...**: select `D:\MPC-HC Discord\assets\icon.ico` → **OK**.

---

## 2. How to Run Manually

Double-click `run.bat` in `D:\MPC-HC Discord`, or run any of the commands below from a terminal in the project folder:

| Command | Behavior |
|---|---|
| `run.bat` | Normal launch — smart 24h `npm update` check (skips if offline) + launches hidden in System Tray |
| `run.bat --force-update` | Forces an immediate `npm update`, then launches in System Tray |
| `run.bat --no-update` | Skips the update check and launches immediately in System Tray |
| `run.bat --console` | Runs in the foreground terminal with live log output (useful for debugging) |
| `node src/index.js` | Starts the Node.js app directly without running the `.bat` updater |
| `npm run start:console` | Starts directly in console mode via npm |
| `update.bat` | Opens an interactive window to manually update npm dependencies |

> **One-time MPC prerequisite:** In MPC-HC / MPC-BE, go to `View > Options > Player > Web Interface` and enable **Listen on port** (`13579` by default).
>
> **Controls:** Once running, right-click the **MPC-HC Discord RPC** icon in your Windows System Tray to view status, pause/resume RPC, edit/reload config, view logs, check for updates, or exit. It never auto-starts with Windows and shuts down cleanly on PC turn-off.

---

## What's New in 2.0
- **Zero Auto-Start & Clean Shutdown**: Removed PM2 completely. Starts only when you launch it, clears your Discord status automatically on exit or Windows shutdown, and leaves no background daemon behind.
- **Windows System Tray Integration**: Runs silently in the System Tray (no taskbar clutter) with a right-click menu for live status, **Pause/Resume RPC**, **Reload Config**, **Edit Config**, **View Log**, **Clear Artwork Cache**, **Check for Updates**, and **Exit**.
- **Modern Watching / Listening + Live Progress Bar**: Automatically switches between **Watching** (videos) and **Listening** (audio files) with Discord's native live progress bar and instant seek synchronization.
- **Automatic Cover Art & Episode Enrichment**: Parses Movie, TV Show (`S01E02`), Anime, and Music filenames and fetches cover art automatically (via IMDb, TVMaze, AniList, iTunes, and optional TMDB) with local caching and automatic fallback to the MPC-HC / MPC-BE logo.
- **Smart Filename Cleaner**: Decodes HTML entities, strips release/codec noise (`1080p`, `x265`, `WEB-DL`, `[SubGroup]`, etc.), and formats clean titles.
- **Privacy Filter & Auto-Clear**: Hide specific folders, keywords, or extensions, and automatically clear your Discord status whenever MPC is **Paused** or **Idle**.
- **Smart Auto-Updating Launcher & Desktop Shortcut**: `run.bat` checks and updates npm dependencies at most once every 24 hours (skipping seamlessly if offline), enforces a single running instance, and launches via the **MPC-HC Discord RPC** Desktop shortcut.

---

## Configuration (`config.json`)

Right-click the System Tray icon → **Edit Config...**, save your changes, then click **Reload Config** (no restart needed).

### `mpc`
- `host` (default `"127.0.0.1"`): MPC Web Interface host.
- `port` (default `13579`): MPC Web Interface port.
- `pollIntervalMs` (default `2000`): How often to poll MPC playback state (ms).
- `requestTimeoutMs` (default `2500`): HTTP timeout per poll (ms).

### `discord`
- `clientId` (default `"1461687438417072159"`): Discord Application Client ID.
- `activityMode` (default `"auto"`): `"auto"` (`Watching` for video / `Listening` for audio), `"watching"`, `"listening"`, or `"classic"` (`Playing`).
- `statusDisplay` (default `"details"`): What Discord displays in the member sidebar (`"details"`, `"state"`, or `"name"`).
- `showProgressBar` (default `true`): Sends both start & end timestamps so Discord renders a live progress bar.
- `showRemainingTime` (default `false`): Used only when `showProgressBar` is `false`.
- `clearOnIdle` (default `true`): Clears Discord status when MPC is idle or stopped.
- `clearOnPause` (default `true`): Clears Discord status when playback is paused.
- `pauseGraceSeconds` (default `0`): Optional delay before clearing status on pause (e.g., `5` seconds).

### `parsing`
- `smartCleaning` (default `true`): Extracts Movie/TV/Anime/Music metadata, strips codec/release tags, and repairs broken apostrophes/contractions (e.g. `Outlaw s lullaby` → `Outlaw's lullaby`).
- `ignoreBrackets` (default `true`): Removes `[...]` tags.
- `ignoreFiletype` (default `true`): Hides file extensions (`.mkv`, `.mp4`, `.flac`, etc.).
- `replaceUnderscore` (default `true`): Replaces `_` with spaces.
- `replaceDots` (default `true`): Replaces `.` with spaces.
- `useFolderContext` (default `true`): Uses meaningful parent folder names (e.g. `Yakuza\`) to improve music cover art matching and Discord subtitle display, while ignoring generic folders like `Music`, `Downloads`, or `CD1`.
- `readAudioTags` (default `true`): Reads embedded ID3v2 / FLAC Vorbis title, artist, and album tags when available.
- `ignoredContextFolders` (default `[]`): Extra folder names you don't want used as music context.

### `artwork`
- `enabled` (default `true`): Fetches cover art via IMDb, TVMaze, AniList, iTunes, and Deezer (no API key required).
- `cacheTtlDays` (default `7`): Days to cache artwork lookups in `cache/artwork.json`.
- `tmdbApiKey` (default `""`): Optional free [TMDB](https://www.themoviedb.org/settings/api) API key for enhanced movie/TV matching.

### `privacy`
- `enabled` (default `true`): Enables privacy filtering.
- `ignoredFolders` (default `[]`): Folder paths or folder names to hide, e.g. `["D:\\Private", "Personal"]`.
- `ignoredKeywords` (default `[]`): Case-insensitive keywords to hide if matched in filename or path.
- `ignoredExtensions` (default `[]`): File extensions to hide, e.g. `["mp3", "wav"]`.

### `tray` & `updates`
- `tray.enabled` (default `true`): Show System Tray icon.
- `tray.showStartupNotification` (default `true`): Show brief notification balloon on launch.
- `updates.autoUpdate` (default `true`): Enable periodic npm dependency auto-updates in `run.bat`.
- `updates.intervalHours` (default `24`): Minimum hours between automatic npm update checks.

---

## License
This software is free for anyone to download, install, and use, **without modification**. Creating or distributing modified versions is not permitted without prior written permission. See [LICENSE](LICENSE) for full terms.

## Backup of v1.0
Your original v1.0 files are preserved locally in `v1-backup\` (excluded from Git via `.gitignore`).
