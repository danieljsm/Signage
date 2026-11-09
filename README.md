# FRAME/WORK Signage

A small self-hosted signage system for Ubuntu Studio. Upload 1920 x 1080 JPEG, PNG, or WebP images, assign non-overlapping local-time slots, and show the scheduled image in a fullscreen browser player. Uploaded images and the schedule remain on the host in `instance/`.

## Deploy on Ubuntu Studio

On the Ubuntu Studio machine, install Git, clone this repository, and run the installer:

```bash
sudo apt update && sudo apt install -y git
git clone https://github.com/OWNER/REPOSITORY.git signage
cd signage
sudo bash deploy/install.sh
```

The installer installs the server dependencies and system service, prompts you to set admin credentials, and installs the desktop autostart entry for the selected Ubuntu user. It does not enable desktop auto-login; configure that in Ubuntu Studio's user settings if the signage player should start after reboot without manual sign-in.

Open `http://localhost:8080` on the signage computer or `http://<computer-ip>:8080` from another computer on the same trusted network. Sign in with the admin username and password from `/etc/signage/signage.env`. The display-only player is at `/display`.

## Start the player on HDMI 2

The web server starts at boot. The player controller and fullscreen signage player start when the Ubuntu Studio desktop account logs in. The dashboard's **Start on HDMI 2** button asks the desktop-session controller to launch the player on the connected `HDMI-2` output. The controller listens on loopback only. This requires an X11 session, `xrandr`, and a connected HDMI-2 display. If the output is not enabled yet, the controller enables it to the right of the primary display; if the output is unavailable, the dashboard reports the reason. The desktop session must be logged in for the controller and display to run.

## Scheduling behavior

Schedule times are entered in the web browser's local timezone and stored as absolute timestamps, so remote management works across timezones. Each schedule includes a start and end time; its image is shown while the current time falls in that interval. Overlapping slots are rejected. Between slots, the player shows a quiet standby screen. Data is stored under `/opt/signage/instance/`; back up that directory to preserve the library and schedule.

Limit administration access to a trusted LAN or firewall the server. A signed session protects management pages and endpoints; the display and uploaded media endpoints are intentionally public to the local network.