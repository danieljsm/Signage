# FRAME/WORK Signage

A cross-platform self-hosted signage app for Windows and Ubuntu Studio. Upload 1920 x 1080 JPEG, PNG, or WebP images, assign non-overlapping local-time slots, and show the scheduled image in a fullscreen browser player. Uploaded images and the schedule remain on the host in `instance/`.

## Deploy on Ubuntu Studio

On the Ubuntu Studio machine, install Git and GitHub CLI, authenticate to this private repository, clone it, and run the installer:

```bash
sudo apt update && sudo apt install -y git gh
gh auth login --hostname github.com --git-protocol https --web
git clone https://github.com/danieljsm/Signage.git signage
cd signage/apps/python
sudo bash deploy/install.sh
```

The installer installs the server and desktop dependencies, starts the system service, and installs the player autostart entry and desktop manager shortcut. It does not enable desktop auto-login; configure that in Ubuntu Studio's user settings if the signage player should start after reboot without manual sign-in.

The first login uses the username `admin`. If `SIGNAGE_ADMIN_PASSWORD` is set in the installer configuration, that password is used; otherwise the server generates a random initial password and prints it once in the service log (`journalctl -u signage`). The first login requires setting a new password. Existing installations keep their configured admin credentials when creating the user store. Open **FRAME/WORK Signage** from the Applications menu for a desktop window, or use `http://localhost:8080`. The display-only player is at `/display`.

## Deploy on Windows

Install Python 3.11 or newer, Microsoft Edge or Google Chrome, and the Microsoft Edge WebView2 Runtime. For a fresh clone, run these commands in PowerShell; Git Credential Manager will prompt for GitHub access if needed:

```powershell
git clone https://github.com/danieljsm/Signage.git
cd Signage\apps\python
powershell -ExecutionPolicy Bypass -File .\deploy\install-windows.ps1
```

If `C:\Users\Daniel\Signage` already exists, update it instead of cloning again:

```powershell
cd C:\Users\Daniel\Signage\apps\python
git pull --ff-only origin main
powershell -ExecutionPolicy Bypass -File .\deploy\install-windows.ps1
```

The installer stores the app under `%LOCALAPPDATA%\Signage`, adds a Windows Startup shortcut for the web server and player controller, and adds **FRAME/WORK Signage Manager** to the Start Menu. The first login uses the username `admin`. If `SIGNAGE_ADMIN_PASSWORD` is set in `signage.env.json`, that password is used; otherwise the server generates a random initial password and prints it once on startup. The first login requires setting a new password. Existing installations keep their configured admin credentials when creating the user store. The dashboard's **Start on display 2** button launches the kiosk player on the monitor Windows identifies as `DISPLAY2`. Configure that monitor in Windows Display Settings first.

## User management

The first account is an administrator. Administrators can add manager or administrator accounts and remove other accounts. New accounts must change their temporary password at first sign-in. Managers can upload images and manage schedules but cannot manage users. Change your password from the account name in the dashboard header.

## Stop or uninstall on Windows

From `apps/python` in PowerShell, stop the Signage server, player controller, and kiosk browser:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\stop-windows.ps1
```

Uninstall the app and shortcuts while preserving media, schedules, and user data in a timestamped `%LOCALAPPDATA%\Signage-data-backup-*` folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\uninstall-windows.ps1
```

To also permanently delete the app's media, schedules, and user data, pass `-PurgeData`:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\uninstall-windows.ps1 -PurgeData
```

## Start the player on Ubuntu HDMI 2

The web server starts at boot. The player controller and fullscreen signage player start when the Ubuntu Studio desktop account logs in. The dashboard's **Start on display 2** button asks the desktop-session controller to launch the player on the connected `HDMI-2` output. The controller listens on loopback only. This requires an X11 session, `xrandr`, and a connected HDMI-2 display. If the output is not enabled yet, the controller enables it to the right of the primary display; if the output is unavailable, the dashboard reports the reason. The desktop session must be logged in for the controller and display to run.

The target output defaults to `HDMI-2`/`HDMI-A-2` and can be changed with the
`SIGNAGE_PLAYER_OUTPUT` environment variable when the xrandr name differs on
your hardware (for example `HDMI-A-1` on a Raspberry Pi — check
`xrandr --query`). `SIGNAGE_DISPLAY_URL` overrides the player's server URL if
the web server does not listen on `127.0.0.1:8080`. Set both in the desktop
autostart entry (e.g. the `signage-player.desktop` `Environment=` line) or the
session profile.

## Scheduling behavior

Schedule times are entered in the web browser's local timezone and stored as absolute timestamps, so remote management works across timezones. Each schedule includes a start and end time; its image is shown while the current time falls in that interval. Overlapping slots are rejected. Between slots, the player shows a quiet standby screen. Data is stored under `/opt/signage/instance/`; back up that directory to preserve the library and schedule.

Limit administration access to a trusted LAN or firewall the server. A signed session protects management pages and endpoints; the display and uploaded media endpoints are intentionally public to the local network.