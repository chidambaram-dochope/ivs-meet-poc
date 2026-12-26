# IVS Meet: Build Manual (A to Z)

A 1:1 video calling and chat web app on **Amazon IVS Real-Time Streaming + IVS Chat**, running on the EC2 server you already launched, in **Mumbai (ap-south-1)**.

Everything below uses your details:

| | |
|---|---|
| Server | Amazon Linux 2023, t2.small, Elastic IP **<ELASTIC_IP>** |
| SSH key | **<YOUR_KEY_NAME>** (file: `<YOUR_KEY_NAME>.pem`) |
| Instance role | **ivs-poc-ec2-role** (created by your admin, attached to the instance) |
| App address | **https://<ELASTIC_IP>/** |
| Stack | Apache + PHP 8.2 (PHP-FPM) + MariaDB |
| Users | Chitu (chidambaram.k@cloudworkmates.com) and Dharmesh Prabhu (dharmesh@cloudworkmates.com), password `test123` |
| Features | Login, online status, ring/accept/decline, device check, mute, camera, screen share, emoji reactions, raise hand, chat (kept 30 min after the call) |

The application code was syntax-checked (PHP lint and Node syntax check), but it has **not** been run against a live AWS account. Part 4 includes a smoke test that proves the AWS side works before you try a call.

> **Why this manual still uses HTTPS (with no certificate purchase).** Browsers refuse to give a web page the camera or microphone unless the page is HTTPS (or `localhost`). Over plain `http://<ELASTIC_IP>/` the login page would work but video calls and screen share would not. Step 2.3 generates a free **self-signed certificate** with one command. You never buy or manage anything; the only visible effect is a one-time "not private" warning that each tester clicks through. If you still want no certificate at all, Appendix D describes an HTTP-only mode that works only after a browser flag is changed on each tester's machine (not recommended, and not tested).

---

## How the pieces fit

```
Browser (HTML, CSS, JS)
  |-- IVS Web Broadcast SDK --- WebRTC --> IVS Real-Time Stage (one per call)
  |-- Chat WebSocket ---------- WSS ----> IVS Chat room (one per call)
  '-- fetch() over HTTPS ------------------> EC2: Apache + PHP-FPM + MariaDB
                                               |  AWS SDK for PHP (instance role)
                                               '--> IVS Real-Time API, IVS Chat API (ap-south-1)
```

PHP never touches video or audio. It handles login, who is online and call state, and creates the IVS Stage, chat room and tokens. The browsers connect to IVS directly.

## Conventions

- Commands marked **Your computer** run in a terminal on your own machine (Mac, Linux or Windows PowerShell).
- Commands marked **Server** run on the EC2 instance after you SSH in and become root.
- Paste one command block at a time and wait for the prompt before the next.

---

# Part 1: Check the server you launched and connect

## 1.1 Checklist (EC2 console, region Mumbai)

| Item | Must be |
|---|---|
| Instance | Amazon Linux 2023, running (t2.small is fine) |
| Elastic IP | <ELASTIC_IP> associated with the instance |
| IAM role | **ivs-poc-ec2-role** attached (EC2 > select instance > **Security** tab > IAM role). If missing: Actions > Security > **Modify IAM role** |
| Key pair | `<YOUR_KEY_NAME>` |
| Security group inbound | **22** from your IP, **80** and **443** from anywhere (`0.0.0.0/0`) |

If 80 or 443 are missing: EC2 > Security Groups > your group > **Edit inbound rules** > add HTTP and HTTPS from Anywhere-IPv4. Port 80 is only used to redirect to HTTPS. You do not need to open anything else (IVS media goes straight from the browsers to IVS).

## 1.2 Connect with SSH (Your computer)

Mac or Linux:

```bash
chmod 400 <YOUR_KEY_NAME>.pem
ssh -i <YOUR_KEY_NAME>.pem ec2-user@<ELASTIC_IP>
```

Windows PowerShell (first make the key file private, once):

```powershell
icacls .\<YOUR_KEY_NAME>.pem /inheritance:r /grant:r "$($env:USERNAME):R"
ssh -i .\<YOUR_KEY_NAME>.pem ec2-user@<ELASTIC_IP>
```

Type `yes` if asked about the host fingerprint. Then become root. **Every command in Parts 1.3 to 6 runs here, as root, unless marked Your computer.**

```bash
sudo -i
whoami          # prints: root
```

## 1.3 Confirm the instance role works (Server)

```bash
aws sts get-caller-identity
aws ivs-realtime list-stages --region ap-south-1
```

Expected:

- The first command shows an `Arn` containing `assumed-role/ivs-poc-ec2-role/`.
- The second prints an empty list (for example `{"stages": []}`). That also proves IVS Real-Time is available in Mumbai.

If you see `Unable to locate credentials`, the role is not attached to the instance (see 1.1). If you see `AccessDenied` for `ivs:ListStages`, ask your admin to check the role's inline policy (it must contain the nine actions listed in Part 6.3). Note: `ivschat:ListRooms` is deliberately not in the role, so do not test chat with `list-rooms`; the smoke test in Part 4 covers chat.

---

# Part 2: Prepare the server (Server, as root)

## 2.1 Install packages

```bash
dnf -y update
dnf -y install httpd mod_ssl php8.2 php8.2-fpm php8.2-mysqlnd php8.2-mbstring php8.2-xml php8.2-opcache \
               mariadb105-server git unzip cronie
```

If `dnf` says a `php8.2` package is not found, run `dnf list available 'php8*' | head -30` and use the newest PHP 8.x set that lists `-fpm` and `-mysqlnd`. The code needs PHP 8.1 or newer.

```bash
php -v | head -1
httpd -v | head -1
mariadb --version
```

## 2.2 Start MariaDB and create the database and user

This generates a random database password and saves it in a root-only file, so you can recover it if your SSH session drops.

```bash
systemctl enable --now mariadb

openssl rand -hex 16 > /root/ivs_db_pass.txt
chmod 600 /root/ivs_db_pass.txt
DB_PASS=$(cat /root/ivs_db_pass.txt)

mysql <<SQL
CREATE DATABASE IF NOT EXISTS ivspoc CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'ivsapp'@'localhost'  IDENTIFIED BY '${DB_PASS}';
CREATE USER IF NOT EXISTS 'ivsapp'@'127.0.0.1' IDENTIFIED BY '${DB_PASS}';
GRANT ALL PRIVILEGES ON ivspoc.* TO 'ivsapp'@'localhost';
GRANT ALL PRIVILEGES ON ivspoc.* TO 'ivsapp'@'127.0.0.1';
FLUSH PRIVILEGES;
SQL

mysql -e "SHOW DATABASES LIKE 'ivspoc';"
```

You should see `ivspoc` listed. (A fresh MariaDB on Amazon Linux lets root connect through the local socket, so no root password is needed here.)

## 2.3 Create the self-signed certificate for <ELASTIC_IP>

```bash
EIP=<ELASTIC_IP>

openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
  -keyout /etc/pki/tls/private/ivs-poc.key \
  -out /etc/pki/tls/certs/ivs-poc.crt \
  -subj "/CN=$EIP" \
  -addext "subjectAltName=IP:$EIP"

chmod 600 /etc/pki/tls/private/ivs-poc.key
ls -l /etc/pki/tls/certs/ivs-poc.crt /etc/pki/tls/private/ivs-poc.key
```

Both files must be listed. The certificate is valid for 365 days.

## 2.4 Configure Apache and PHP-FPM

This replaces the default HTTPS and welcome pages with one site whose document root is the app's `public` folder.

```bash
mkdir -p /var/www/ivs-poc

[ -f /etc/httpd/conf.d/ssl.conf ]     && mv /etc/httpd/conf.d/ssl.conf /etc/httpd/conf.d/ssl.conf.disabled
[ -f /etc/httpd/conf.d/welcome.conf ] && mv /etc/httpd/conf.d/welcome.conf /etc/httpd/conf.d/welcome.conf.disabled

cat > /etc/httpd/conf.d/ivs-poc.conf <<'EOF'
Listen 443 https
ServerTokens Prod
ServerSignature Off

<VirtualHost *:80>
    RewriteEngine On
    RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]
</VirtualHost>

<VirtualHost *:443>
    DocumentRoot /var/www/ivs-poc/public

    SSLEngine on
    SSLProtocol -all +TLSv1.2 +TLSv1.3
    SSLCertificateFile    /etc/pki/tls/certs/ivs-poc.crt
    SSLCertificateKeyFile /etc/pki/tls/private/ivs-poc.key

    <Directory /var/www/ivs-poc/public>
        Options -Indexes +FollowSymLinks
        AllowOverride None
        Require all granted
        DirectoryIndex index.php
    </Directory>

    <FilesMatch "\.php$">
        SetHandler "proxy:unix:/run/php-fpm/www.sock|fcgi://localhost"
    </FilesMatch>

    Header always set X-Content-Type-Options "nosniff"
    Header always set X-Frame-Options "DENY"
    Header always set Referrer-Policy "same-origin"
    Header always set Permissions-Policy "camera=(self), microphone=(self), display-capture=(self)"

    ErrorLog  /var/log/httpd/ivs-poc-error.log
    CustomLog /var/log/httpd/ivs-poc-access.log combined
</VirtualHost>
EOF

sed -i 's/^expose_php.*/expose_php = Off/' /etc/php.ini
httpd -t
```

`httpd -t` must print `Syntax OK`.

## 2.5 Install Composer and the AWS SDK for PHP

```bash
cd /tmp
php -r "copy('https://getcomposer.org/installer', 'composer-setup.php');"
php composer-setup.php --install-dir=/usr/local/bin --filename=composer
rm -f composer-setup.php

cd /var/www/ivs-poc
export COMPOSER_ALLOW_SUPERUSER=1
composer require aws/aws-sdk-php --no-interaction
ls vendor/autoload.php
```

The last line must print `vendor/autoload.php`.

## 2.6 Allow outbound connections if SELinux is enforcing

```bash
getenforce
setsebool -P httpd_can_network_connect 1 2>/dev/null || true
setsebool -P httpd_can_network_connect_db 1 2>/dev/null || true
```

---

# Part 3: Put the application code on the server

## 3.1 Copy the zip up (Your computer)

Download `ivs-poc.zip` from the chat, open a terminal in the folder where it was saved, and run:

```bash
scp -i <YOUR_KEY_NAME>.pem ivs-poc.zip ec2-user@<ELASTIC_IP>:/tmp/
```

On Windows PowerShell use `scp -i .\<YOUR_KEY_NAME>.pem .\ivs-poc.zip ec2-user@<ELASTIC_IP>:/tmp/`.

## 3.2 Unpack it (Server, as root)

```bash
unzip -o /tmp/ivs-poc.zip -d /var/www/ivs-poc
cd /var/www/ivs-poc
find . -path ./vendor -prune -o -type f -print | sort
```

You should see exactly these 26 files (plus the Composer files and `vendor/`, which are skipped above):

```
cli/seed.php
cli/test_aws.php
config.php
cron/cleanup.php
lib/aws.php
lib/bootstrap.php
lib/calls.php
public/api/call_accept.php
public/api/call_decline.php
public/api/call_end.php
public/api/call_start.php
public/api/call_tokens.php
public/api/chat_history.php
public/api/chat_save.php
public/api/heartbeat.php
public/api/logout.php
public/api/screen_token.php
public/assets/css/app.css
public/assets/js/common.js
public/assets/js/lobby.js
public/assets/js/room.js
public/assets/js/theme.js
public/index.php
public/lobby.php
public/room.php
sql/schema.sql
```

Check that every PHP file has valid syntax. No output other than the final `ok` means success:

```bash
cd /var/www/ivs-poc
find . -path ./vendor -prune -o -name '*.php' -print | while read f; do php -l "$f" | grep -v "^No syntax errors"; done; echo ok
```

> **Where the files go:** `/var/www/ivs-poc/`. Only the `public/` folder is served by Apache. `config.php`, `lib/`, `sql/`, `cli/` and `cron/` are outside the web root, so they can never be downloaded.

> **If you cannot use scp**, Appendix C lists every file as a paste-in block that creates it directly on the server. Use that instead of this part, then continue at Part 4.

---

# Part 4: Configure, initialise and start (Server, as root)

## 4.1 Put the database password into the config

```bash
cd /var/www/ivs-poc
sed -i "s/CHANGE_ME_DB_PASSWORD/$(cat /root/ivs_db_pass.txt)/" config.php
grep -n "pass" config.php
```

The `pass` line must now show a 32-character hex string instead of `CHANGE_ME_DB_PASSWORD`.

## 4.2 Create the database tables

```bash
mysql ivspoc < /var/www/ivs-poc/sql/schema.sql
mysql ivspoc -e "SHOW TABLES;"
```

You should see `calls`, `messages` and `users`.

## 4.3 Set file ownership and permissions

Apache/PHP-FPM run as the `apache` user. Files are readable by that user but not writable.

```bash
chown -R root:apache /var/www/ivs-poc
find /var/www/ivs-poc -type d -exec chmod 750 {} \;
find /var/www/ivs-poc -type f -exec chmod 640 {} \;
chmod 640 /var/www/ivs-poc/config.php
```

## 4.4 Create the two users

```bash
cd /var/www/ivs-poc
sudo -u apache php cli/seed.php
```

Expected output:

```
Seeded: Chitu <chidambaram.k@cloudworkmates.com>
Seeded: Dharmesh Prabhu <dharmesh@cloudworkmates.com>
Password: test123 (default)
```

Because the server is reachable from the whole internet, consider a stronger password than `test123`. To use your own, run this instead (replace the value; you can run it again any time to change or reset it, which also clears a login lock-out):

```bash
cd /var/www/ivs-poc
sudo -u apache env SEED_PASSWORD='ChangeMe-Strong-Pass-1' php cli/seed.php
```

## 4.5 Smoke-test the AWS connection (do not skip)

This proves the instance role, region and IVS permissions work, before any browser is involved. It creates and immediately deletes a Stage and a chat room.

```bash
cd /var/www/ivs-poc
sudo -u apache php cli/test_aws.php
```

Expected last line: `ALL GOOD: IVS Real-Time and IVS Chat are reachable from this server.`

If it fails, see the troubleshooting table in Part 6.

## 4.6 Start the web server

```bash
systemctl enable --now php-fpm
systemctl enable --now httpd
systemctl is-active httpd php-fpm mariadb
```

All three lines must say `active`. Check the site answers locally:

```bash
curl -k -s -o /dev/null -w "HTTPS login page: %{http_code}\n" https://localhost/index.php
curl -s -o /dev/null -w "HTTP redirect:      %{http_code}\n" http://localhost/
```

Expected: `HTTPS login page: 200` and `HTTP redirect: 301`.

## 4.7 Schedule the cleanup job (chat expiry after 30 minutes)

```bash
systemctl enable --now crond

touch /var/log/ivs-cleanup.log
chown apache:apache /var/log/ivs-cleanup.log

cat > /etc/cron.d/ivs-poc <<'EOF'
*/5 * * * * apache /usr/bin/php /var/www/ivs-poc/cron/cleanup.php >> /var/log/ivs-cleanup.log 2>&1
EOF
chmod 644 /etc/cron.d/ivs-poc

sudo -u apache php /var/www/ivs-poc/cron/cleanup.php
```

The manual run should print a line like `... cleanup done: 0 stale, 0 chat expired`.

---

# Part 5: Test it with two users

You need two separate browser sessions (two profiles, a normal and an Incognito window, or two computers). Use a current Chrome, Edge or Firefox. Safari also works but is the one most likely to behave differently, so test it last.

## 5.1 First visit and the certificate warning

1. In browser A open **https://<ELASTIC_IP>/**.
2. The browser warns that the connection is not private, because the certificate is self-signed. In Chrome click **Advanced** > **Proceed to <ELASTIC_IP> (unsafe)**. In Firefox click **Advanced** > **Accept the Risk and Continue**. In Edge click **Advanced** > **Continue to <ELASTIC_IP> (unsafe)**.
3. Do the same in browser B.

## 5.2 Walk-through

| Step | Do this | You should see |
|---|---|---|
| 1 | Browser A: sign in as `chidambaram.k@cloudworkmates.com` / `test123` | The lobby, with Dharmesh shown **Offline** |
| 2 | Browser B: sign in as `dharmesh@cloudworkmates.com` / `test123` | Within about 15 seconds Dharmesh appears **Online** in A |
| 3 | A: click **Call** next to Dharmesh | A moves to the device check page |
| 4 | A: allow camera and microphone when prompted | Your own video, and the microphone bar moves when you speak |
| 5 | A: click **Play test sound** | A short tone from the selected speaker |
| 6 | B (lobby) | Within about 3 seconds an **Incoming call** dialog with a ring tone (the tone may stay silent until the page has had one click, but the dialog always appears) |
| 7 | A: click **Join call** | A "Calling Dharmesh..." screen |
| 8 | B: click **Accept**, allow camera and microphone, then **Join call** | Both see and hear each other. A timer appears in the header |
| 9 | Click the microphone button on one side | The other side sees a muted icon on that person's tile |
| 10 | Click the camera button | The other side sees the person's avatar instead of video |
| 11 | Click **Share screen** and choose a window | The other side gets a large screen tile above the camera tiles |
| 12 | Click the smile button, pick an emoji | The emoji floats up on both screens |
| 13 | Click the hand | A hand icon on that tile and a toast on the other side |
| 14 | Click the chat button, send messages both ways | Messages appear live on both sides; the unread badge counts while the panel is closed |
| 15 | Refresh one browser during the call | After the device check and **Join call**, the call and the chat history come back |
| 16 | Click the red **End call** button | Both sides switch to a chat-only view with a countdown (about 30 minutes) |
| 17 | Go back to the lobby | A **Recent chat** card with the time left |
| 18 | Wait 30 to 35 minutes | The chat closes and the messages are gone (the cleanup job runs every 5 minutes) |

Also test: **Decline** (the caller sees "declined"), an unanswered call (becomes "did not answer" after 30 seconds), and a wrong password five times (locks sign-in for 5 minutes).

## 5.3 Audio quality checklist

- Use **headphones** on at least one side for the first test; laptop speakers plus microphone can cause echo even with echo cancellation on.
- The microphone bar in the device check must move when you speak. If it does not, choose a different microphone in the drop-down.
- Echo cancellation, noise suppression and auto gain are requested automatically; no setting is needed.
- If the other person cannot hear you, check the muted icon on your own tile and your operating system's microphone permission for the browser.

---

# Part 6: Operate and troubleshoot

## 6.1 Where to look (Server, as root)

| What | Command |
|---|---|
| PHP and application errors | `tail -50 /var/log/httpd/ivs-poc-error.log` and `tail -50 /var/log/php-fpm/www-error.log` |
| Web requests | `tail -50 /var/log/httpd/ivs-poc-access.log` |
| Cleanup job | `tail -20 /var/log/ivs-cleanup.log` |
| Restart everything | `systemctl restart php-fpm httpd` |
| Reset both passwords and clear lock-outs | `cd /var/www/ivs-poc && sudo -u apache php cli/seed.php` |
| See recent calls | `mysql ivspoc -e "SELECT id,caller_id,callee_id,status,created_at,ended_at FROM calls ORDER BY id DESC LIMIT 10;"` |
| IVS Stages left over | `aws ivs-realtime list-stages --region ap-south-1` |

## 6.2 Common problems

| Symptom | Likely cause and fix |
|---|---|
| `ssh` says "Permission denied (publickey)" | Wrong key file, wrong user, or key permissions. Use `ec2-user`, the `<YOUR_KEY_NAME>.pem` file, and `chmod 400` (Mac/Linux) or the `icacls` command (Windows). |
| `ssh` times out | Port 22 is not open to your current IP. EC2 > Security Groups > Edit inbound rules > add SSH from **My IP** (your IP may have changed). |
| Browser cannot open `https://<ELASTIC_IP>/` | Ports 80 and 443 not open in the security group, `httpd` not running (`systemctl status httpd`), or the browser warning was not accepted. |
| `test_aws.php` says AccessDenied | The role's policy is missing an action. Compare it with the nine actions in Part 6.3 and ask your admin to fix it. |
| `test_aws.php` cannot find credentials or times out | The role is not attached to the instance (EC2 > Security tab) or the instance cannot reach the internet. |
| `test_aws.php` says the client or service is not found | The SDK did not install fully. Re-run `composer require aws/aws-sdk-php` in `/var/www/ivs-poc`, and make sure `php -v` is 8.1 or newer. |
| Blank page or HTTP 500 | Look at `/var/log/httpd/ivs-poc-error.log` and `/var/log/php-fpm/www-error.log`. Usually a wrong DB password in `config.php`, or permissions (re-run step 4.3). |
| "Not Found" or PHP source shown as text | PHP-FPM is not running or not wired in: `systemctl status php-fpm`, and check `/run/php-fpm/www.sock` exists. |
| Camera and microphone prompt never appears | The page is not HTTPS, or the browser blocked it earlier. Use `https://`, click the padlock/warning icon in the address bar, allow camera and microphone, then reload. |
| "Could not load the IVS video library" | The browser cannot reach `web-broadcast.live-video.net` (corporate proxy or ad blocker). Allow that host or try another network. |
| Call rings but no video or audio | Open the browser developer console (F12) and look for errors. Check both sides clicked **Join call** and allowed camera and microphone. |
| Call connects but no sound | Click anywhere on the page, check the speaker drop-down in the device check, and the muted icon on the other person's tile. |
| Chat shows "reconnecting" | The chat token is single-use; the page fetches a new one automatically every 2 seconds. If it keeps failing, check the error log for `call_tokens` errors and that the chat room still exists (it is deleted 30 minutes after the call ends). |
| Contact stays Offline | The other user must have a page open (lobby or call). They count as online if they sent a heartbeat in the last 15 seconds. |
| Locked out of sign-in | Wait 5 minutes or run the reset command in 6.1. |
| Works on Chrome, odd on Safari | Safari is stricter about autoplay and WebRTC. Click the page once after joining, and keep Safari up to date. |

## 6.3 The role your admin created (reference)

Role `ivs-poc-ec2-role`, trusted by `ec2.amazonaws.com`, with an inline policy allowing these actions on `*`:

`ivs:CreateStage`, `ivs:DeleteStage`, `ivs:GetStage`, `ivs:ListStages`, `ivs:CreateParticipantToken`, `ivschat:CreateRoom`, `ivschat:DeleteRoom`, `ivschat:GetRoom`, `ivschat:CreateChatToken`.

---

# Part 7: Clean up when you are done

You cannot delete resources, so hand this to your admin. Send them the table below and tell them the Elastic IP is billed hourly until it is released, even if the instance is stopped.

| Resource | Name or how to find it |
|---|---|
| EC2 instance | The one with Elastic IP <ELASTIC_IP> (tag Name `ivs-poc` if you named it) |
| Elastic IP | <ELASTIC_IP> (release it after terminating the instance) |
| Security group | The group attached to that instance (delete after the instance is gone) |
| Key pair | `<YOUR_KEY_NAME>` (optional) |
| IAM role and instance profile | `ivs-poc-ec2-role` with its inline policy |

What you can do yourself with your IVS admin access: remove any leftover IVS Stages from your own computer or the server with the AWS CLI, after reviewing the list.

```bash
aws ivs-realtime list-stages --region ap-south-1
aws ivs-realtime delete-stage --arn <stage-arn> --region ap-south-1
aws ivschat list-rooms --region ap-south-1
aws ivschat delete-room --identifier <room-arn> --region ap-south-1
```

(Run these from your own computer with your IVS-admin credentials. The server's role is intentionally limited and cannot list chat rooms.) The app already deletes each call's Stage when the call ends and each chat room 30 minutes later, so leftovers should be rare.

To pause costs between test days, ask your admin for `ec2:StopInstances` and `ec2:StartInstances`, or ask them to stop the instance. The Elastic IP stays attached while stopped.

---

# Appendix A: What each file does

| File | Purpose |
|---|---|
| `config.php` | Database login, region, chat WebSocket address, timings (ring timeout, online window, 30-minute chat retention), secure-cookie setting |
| `lib/bootstrap.php` | Session, database connection, CSRF protection, JSON helpers, login checks |
| `lib/calls.php` | Call helpers: missed-call expiry, load a call with chat-window status, end a call |
| `lib/aws.php` | IVS Stage and chat room creation, participant and chat tokens (uses the EC2 instance role) |
| `sql/schema.sql` | Tables: `users`, `calls`, `messages` |
| `cli/seed.php` | Creates or resets the two users (optional `SEED_PASSWORD`) |
| `cli/test_aws.php` | AWS connection smoke test |
| `cron/cleanup.php` | Marks missed calls, ends stale calls, deletes chat messages and rooms 30 minutes after a call ends |
| `public/api/heartbeat.php` | Called every 3 seconds: marks you online, returns contacts, incoming or current call, and recent chat |
| `public/api/call_start.php` | Creates the call, the Stage and the chat room |
| `public/api/call_accept.php`, `call_decline.php`, `call_end.php` | Call state changes |
| `public/api/call_tokens.php` | Issues the Stage token and single-use chat token to a call participant |
| `public/api/screen_token.php` | Token for the screen-share stream (a second participant named `uN-screen`) |
| `public/api/chat_save.php`, `chat_history.php` | Saves and loads chat messages for the 30-minute window |
| `public/api/logout.php` | Sign out |
| `public/index.php` | Login page with lock-out after 5 failed attempts |
| `public/lobby.php` + `lobby.js` | Contacts and online status, incoming call dialog and ring tone, rejoin banner, recent chat |
| `public/room.php` + `room.js` | Device check, call screen, controls, chat panel, screen share, call status handling |
| `public/assets/css/app.css` | Gold, black, violet and red theme with dark and light modes |
| `public/assets/js/common.js`, `theme.js` | Shared API helper with CSRF, toasts, theme toggle |

# Appendix B: How the main features work

- **Online status:** every page sends a heartbeat every 3 seconds. A user is online if the last heartbeat was within 15 seconds.
- **Ringing:** the callee's lobby sees `status = ringing` in the next heartbeat and shows the dialog. An unanswered call becomes `missed` after 30 seconds.
- **Video and audio:** each call gets its own IVS Stage. Both users publish camera and microphone and subscribe to each other. The server issues the tokens; the browser joins with the IVS Web Broadcast SDK (version 1.36.0, loaded from the IVS CDN in `room.php`).
- **Screen share:** the sharer joins the same Stage a second time as `uN-screen` and publishes only the screen. The sharer's own copy is not played back to them. IVS Real-Time limits video to 1280 x 720, so shared text is scaled to that size.
- **Chat:** messages travel over the IVS Chat WebSocket. The sender's browser also posts each text message to `chat_save.php` so it can be shown again after a refresh. Emoji reactions, mute state and raise hand are sent as chat messages with an `Attributes.type` and are not stored.
- **30-minute chat window:** when a call ends, the Stage is deleted but the chat room stays. The cleanup job deletes the room and the stored messages once 30 minutes have passed since the call ended.
- **Security basics included:** passwords stored as hashes, sign-in lock-out, CSRF token on every API call, session cookie flagged Secure/HttpOnly/SameSite, tokens issued only to call participants, code and config outside the web root.

# Appendix C: Full source, as paste-in blocks (fallback to the zip)

Use this only if you cannot copy the zip with `scp`. Do Parts 1 and 2 first (so `/var/www/ivs-poc` and `vendor/` exist), then paste each block below as root. Each block creates one file; the text between the first line and the closing `IVSPOC_EOF` is saved exactly as written. After pasting everything, run the syntax check in step 3.2 and continue at Part 4.

## C.1 Configuration and shared PHP libraries

**`/var/www/ivs-poc/config.php`**

```bash
cat > /var/www/ivs-poc/config.php <<'IVSPOC_EOF'
<?php
// Lives OUTSIDE the web root (/var/www/ivs-poc/config.php). Never commit real passwords.
return [
    'db' => [
        'host' => '127.0.0.1',
        'name' => 'ivspoc',
        'user' => 'ivsapp',
        'pass' => 'CHANGE_ME_DB_PASSWORD',
    ],
    'cookie_secure'      => true,  // set to false ONLY for the HTTP-only fallback (Appendix D of the manual)
    'aws_region'         => 'ap-south-1',
    'chat_ws'            => 'wss://edge.ivschat.ap-south-1.amazonaws.com',
    'ring_timeout'       => 30,   // seconds before an unanswered call becomes "missed"
    'online_window'      => 15,   // seconds since last heartbeat to count as online
    'chat_retention_min' => 30,   // chat stays available this long after the call ends
    'token_minutes'      => 60,   // lifetime of Stage and chat tokens
    'max_call_hours'     => 6,    // cron force-ends calls older than this
];
IVSPOC_EOF
```

**`/var/www/ivs-poc/lib/bootstrap.php`**

```bash
cat > /var/www/ivs-poc/lib/bootstrap.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);

date_default_timezone_set('UTC');
require_once __DIR__ . '/../vendor/autoload.php';
require_once __DIR__ . '/calls.php';
require_once __DIR__ . '/aws.php';

if (PHP_SAPI !== 'cli' && session_status() === PHP_SESSION_NONE) {
    session_name('ivspoc');
    session_set_cookie_params([
        'lifetime' => 0,
        'path'     => '/',
        'secure'   => cfg('cookie_secure') !== false,
        'httponly' => true,
        'samesite' => 'Strict',
    ]);
    session_start();
}

function cfg(?string $key = null)
{
    static $c = null;
    if ($c === null) {
        $c = require __DIR__ . '/../config.php';
    }
    return $key === null ? $c : ($c[$key] ?? null);
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo === null) {
        $d = cfg('db');
        $pdo = new PDO(
            "mysql:host={$d['host']};dbname={$d['name']};charset=utf8mb4",
            $d['user'],
            $d['pass'],
            [
                PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES   => true,
            ]
        );
        $pdo->exec("SET time_zone = '+00:00'");
    }
    return $pdo;
}

function q(string $sql, array $params = []): PDOStatement
{
    $st = db()->prepare($sql);
    $st->execute($params);
    return $st;
}

function h(?string $s): string
{
    return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
}

function json_out(array $data, int $code = 200): never
{
    http_response_code($code);
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    echo json_encode($data);
    exit;
}

function json_err(string $msg, int $code = 400): never
{
    json_out(['error' => $msg], $code);
}

function csrf_token(): string
{
    if (empty($_SESSION['csrf'])) {
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['csrf'];
}

function csrf_valid(): bool
{
    $sent = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_POST['_csrf'] ?? '');
    return is_string($sent) && !empty($_SESSION['csrf']) && hash_equals($_SESSION['csrf'], $sent);
}

function current_user(): ?array
{
    if (empty($_SESSION['uid'])) {
        return null;
    }
    $u = q('SELECT id, email, display_name FROM users WHERE id = ?', [$_SESSION['uid']])->fetch();
    return $u ?: null;
}

/** For HTML pages: redirect to login if not signed in. */
function require_login_page(): array
{
    $u = current_user();
    if (!$u) {
        header('Location: /index.php');
        exit;
    }
    return $u;
}

/** For API endpoints: POST + CSRF + login. Returns [user, json body]. */
function api_init(): array
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
        json_err('POST only', 405);
    }
    if (!csrf_valid()) {
        json_err('Bad CSRF token', 403);
    }
    $u = current_user();
    if (!$u) {
        json_err('Not logged in', 401);
    }
    $raw = file_get_contents('php://input');
    $in  = json_decode($raw ?: '[]', true);
    if (!is_array($in)) {
        $in = [];
    }
    return [$u, $in];
}
IVSPOC_EOF
```

**`/var/www/ivs-poc/lib/calls.php`**

```bash
cat > /var/www/ivs-poc/lib/calls.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);

/** Mark unanswered ringing calls as missed. */
function expire_ringing(): void
{
    $t = (int)cfg('ring_timeout');
    q("UPDATE calls SET status = 'missed' WHERE status = 'ringing' AND created_at < NOW() - INTERVAL $t SECOND");
}

/**
 * Load a call the user takes part in, plus helper fields:
 * role (caller|callee), other_id, other_name, chat_open (bool), chat_secs_left (int|null).
 */
function get_call_for_user(int $callId, int $uid): ?array
{
    $ret = (int)cfg('chat_retention_min');
    $row = q(
        "SELECT c.*,
            (c.status IN ('ringing','active')
             OR (c.status = 'ended' AND c.ended_at > NOW() - INTERVAL $ret MINUTE)) AS chat_open,
            CASE WHEN c.status = 'ended'
                 THEN GREATEST(0, $ret * 60 - TIMESTAMPDIFF(SECOND, c.ended_at, NOW()))
                 ELSE NULL END AS chat_secs_left
         FROM calls c
         WHERE c.id = ? AND (c.caller_id = ? OR c.callee_id = ?)",
        [$callId, $uid, $uid]
    )->fetch();

    if (!$row) {
        return null;
    }
    $row['id']        = (int)$row['id'];
    $row['role']      = ((int)$row['caller_id'] === $uid) ? 'caller' : 'callee';
    $row['other_id']  = (int)($row['role'] === 'caller' ? $row['callee_id'] : $row['caller_id']);
    $row['other_name'] = (string)q('SELECT display_name FROM users WHERE id = ?', [$row['other_id']])->fetchColumn();
    $row['chat_open'] = (bool)(int)$row['chat_open'];
    $row['chat_secs_left'] = $row['chat_secs_left'] === null ? null : (int)$row['chat_secs_left'];
    return $row;
}

/** End a call: mark ended and delete the Stage. The chat room is kept for the retention window. */
function end_call(array $call): void
{
    if (!in_array($call['status'], ['ringing', 'active'], true)) {
        return;
    }
    q("UPDATE calls SET status = 'ended', ended_at = NOW() WHERE id = ? AND status IN ('ringing','active')", [$call['id']]);
    if (!empty($call['stage_arn'])) {
        try {
            ivs_delete_stage($call['stage_arn']);
        } catch (Throwable $e) {
            error_log('delete stage failed: ' . $e->getMessage());
        }
        q('UPDATE calls SET stage_arn = NULL WHERE id = ?', [$call['id']]);
    }
}
IVSPOC_EOF
```

**`/var/www/ivs-poc/lib/aws.php`**

```bash
cat > /var/www/ivs-poc/lib/aws.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);

use Aws\Sdk;

function aws_sdk(): Sdk
{
    static $sdk = null;
    if ($sdk === null) {
        // Credentials come from the EC2 instance role automatically.
        $sdk = new Sdk(['region' => cfg('aws_region'), 'version' => 'latest']);
    }
    return $sdk;
}

function ivs_rt()
{
    static $c = null;
    return $c ??= aws_sdk()->createClient('ivs-realtime');
}

function ivs_chat()
{
    static $c = null;
    return $c ??= aws_sdk()->createClient('ivschat');
}

/** Create an empty Stage for a call. Returns the stage ARN. */
function ivs_create_stage(string $name): string
{
    $res = ivs_rt()->createStage(['name' => $name]);
    return $res['stage']['arn'];
}

function ivs_delete_stage(string $arn): void
{
    ivs_rt()->deleteStage(['arn' => $arn]);
}

/** Participant token for the Stage. $userId must be unique per participant. */
function ivs_participant_token(string $stageArn, string $userId, string $displayName, bool $isScreen = false): string
{
    $res = ivs_rt()->createParticipantToken([
        'stageArn'     => $stageArn,
        'userId'       => $userId,
        'duration'     => (int)cfg('token_minutes'),
        'capabilities' => ['PUBLISH', 'SUBSCRIBE'],
        // Attributes are visible to every participant; the client uses them to tell cameras from screen shares.
        'attributes'   => ['displayName' => $displayName, 'uid' => $userId, 'screen' => $isScreen ? '1' : '0'],
    ]);
    return $res['participantToken']['token'];
}

/** Create a chat room for a call. Returns the room ARN. */
function chat_create_room(string $name): string
{
    $res = ivs_chat()->createRoom([
        'name'                        => $name,
        'maximumMessageLength'        => 500,
        'maximumMessageRatePerSecond' => 10,
    ]);
    return $res['arn'];
}

function chat_delete_room(string $arn): void
{
    ivs_chat()->deleteRoom(['identifier' => $arn]);
}

function chat_token(string $roomArn, string $userId, string $displayName): string
{
    $res = ivs_chat()->createChatToken([
        'roomIdentifier'           => $roomArn,
        'userId'                   => $userId,
        'capabilities'             => ['SEND_MESSAGE'],
        'sessionDurationInMinutes' => (int)cfg('token_minutes'),
        'attributes'               => ['displayName' => $displayName],
    ]);
    return $res['token'];
}
IVSPOC_EOF
```

## C.2 Database schema, command-line tools and cleanup job

**`/var/www/ivs-poc/sql/schema.sql`**

```bash
cat > /var/www/ivs-poc/sql/schema.sql <<'IVSPOC_EOF'
CREATE TABLE IF NOT EXISTS users (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  email         VARCHAR(190) NOT NULL UNIQUE,
  display_name  VARCHAR(100) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  last_seen     DATETIME NULL,
  failed_logins INT NOT NULL DEFAULT 0,
  locked_until  DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS calls (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  caller_id     INT NOT NULL,
  callee_id     INT NOT NULL,
  status        ENUM('ringing','active','declined','missed','ended') NOT NULL DEFAULT 'ringing',
  stage_arn     VARCHAR(255) NULL,
  chat_room_arn VARCHAR(255) NULL,
  created_at    DATETIME NOT NULL,
  started_at    DATETIME NULL,
  ended_at      DATETIME NULL,
  INDEX idx_status (status),
  INDEX idx_caller (caller_id),
  INDEX idx_callee (callee_id),
  CONSTRAINT fk_calls_caller FOREIGN KEY (caller_id) REFERENCES users(id),
  CONSTRAINT fk_calls_callee FOREIGN KEY (callee_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS messages (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  call_id    INT NOT NULL,
  sender_id  INT NOT NULL,
  body       VARCHAR(500) NOT NULL,
  created_at DATETIME NOT NULL,
  INDEX idx_call (call_id),
  CONSTRAINT fk_msg_call FOREIGN KEY (call_id) REFERENCES calls(id) ON DELETE CASCADE,
  CONSTRAINT fk_msg_sender FOREIGN KEY (sender_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
IVSPOC_EOF
```

**`/var/www/ivs-poc/cli/seed.php`**

```bash
cat > /var/www/ivs-poc/cli/seed.php <<'IVSPOC_EOF'
<?php
// Usage: php cli/seed.php                      (password for both users: test123)
//        SEED_PASSWORD='something-stronger' php cli/seed.php   (use your own password instead)
// Creates (or resets) the two hardcoded POC users.
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

$users = [
    ['chidambaram.k@cloudworkmates.com', 'Chitu'],
    ['dharmesh@cloudworkmates.com',      'Dharmesh Prabhu'],
];
$password = getenv('SEED_PASSWORD') ?: 'test123';
$hash = password_hash($password, PASSWORD_DEFAULT);

foreach ($users as [$email, $name]) {
    q(
        'INSERT INTO users (email, display_name, password_hash) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE display_name = VALUES(display_name),
                                 password_hash = VALUES(password_hash),
                                 failed_logins = 0, locked_until = NULL',
        [$email, $name, $hash]
    );
    echo "Seeded: $name <$email>\n";
}
echo ($password === 'test123' ? "Password: test123 (default)\n" : "Password set from SEED_PASSWORD\n");
IVSPOC_EOF
```

**`/var/www/ivs-poc/cli/test_aws.php`**

```bash
cat > /var/www/ivs-poc/cli/test_aws.php <<'IVSPOC_EOF'
<?php
// Usage: php cli/test_aws.php
// Smoke test: proves the instance role + region work for IVS Real-Time and IVS Chat.
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

echo "Region: " . cfg('aws_region') . "\n";

$stage = ivs_create_stage('smoke-test-' . time());
echo "Stage created:  $stage\n";
$tok = ivs_participant_token($stage, 'u0', 'Smoke Test');
echo "Stage token OK: " . strlen($tok) . " chars\n";
ivs_delete_stage($stage);
echo "Stage deleted\n";

$room = chat_create_room('smoke-test-' . time());
echo "Chat room created:  $room\n";
$ct = chat_token($room, 'u0', 'Smoke Test');
echo "Chat token OK:  " . strlen($ct) . " chars\n";
chat_delete_room($room);
echo "Chat room deleted\n";

echo "\nALL GOOD: IVS Real-Time and IVS Chat are reachable from this server.\n";
IVSPOC_EOF
```

**`/var/www/ivs-poc/cron/cleanup.php`**

```bash
cat > /var/www/ivs-poc/cron/cleanup.php <<'IVSPOC_EOF'
<?php
// Run every 5 minutes: php /var/www/ivs-poc/cron/cleanup.php
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

$ret   = (int)cfg('chat_retention_min');
$maxHr = (int)cfg('max_call_hours');

// 1) Unanswered calls become "missed".
expire_ringing();

// 2) Force-end calls that have been open far too long (a tab was closed, etc.).
$stale = q("SELECT * FROM calls WHERE status IN ('ringing','active') AND created_at < NOW() - INTERVAL $maxHr HOUR")->fetchAll();
foreach ($stale as $c) {
    end_call($c);
}

// 3) Stages left behind by declined/missed calls.
$orphanStages = q("SELECT * FROM calls WHERE status IN ('declined','missed') AND stage_arn IS NOT NULL")->fetchAll();
foreach ($orphanStages as $c) {
    try {
        ivs_delete_stage($c['stage_arn']);
    } catch (Throwable $e) {
        error_log('cleanup stage: ' . $e->getMessage());
    }
    q('UPDATE calls SET stage_arn = NULL WHERE id = ?', [$c['id']]);
}

// 4) Chat expiry: delete messages and the chat room 30 minutes after the call ended
//    (declined/missed calls have no chat window, so they are cleaned immediately).
$expired = q(
    "SELECT * FROM calls
     WHERE (chat_room_arn IS NOT NULL OR EXISTS (SELECT 1 FROM messages m WHERE m.call_id = calls.id))
       AND (status IN ('declined','missed')
            OR (status = 'ended' AND ended_at < NOW() - INTERVAL $ret MINUTE))"
)->fetchAll();

foreach ($expired as $c) {
    if (!empty($c['chat_room_arn'])) {
        try {
            chat_delete_room($c['chat_room_arn']);
        } catch (Throwable $e) {
            error_log('cleanup room: ' . $e->getMessage());
        }
    }
    q('DELETE FROM messages WHERE call_id = ?', [$c['id']]);
    q('UPDATE calls SET chat_room_arn = NULL WHERE id = ?', [$c['id']]);
}

echo date('c') . " cleanup done: " . count($stale) . " stale, " . count($expired) . " chat expired\n";
IVSPOC_EOF
```

## C.3 API endpoints

**`/var/www/ivs-poc/public/api/heartbeat.php`**

```bash
cat > /var/www/ivs-poc/public/api/heartbeat.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

q('UPDATE users SET last_seen = NOW() WHERE id = ?', [$me['id']]);
expire_ringing();

$win = (int)cfg('online_window');
$ret = (int)cfg('chat_retention_min');

// Contacts (only one other user in this POC, but the code handles many).
$contacts = q(
    "SELECT id, display_name AS name,
            (last_seen IS NOT NULL AND last_seen > NOW() - INTERVAL $win SECOND) AS online
     FROM users WHERE id <> ? ORDER BY display_name",
    [$me['id']]
)->fetchAll();
foreach ($contacts as &$c) {
    $c['id'] = (int)$c['id'];
    $c['online'] = (bool)(int)$c['online'];
}
unset($c);

// A call that is ringing or active for this user.
$call = null;
$curId = q(
    "SELECT id FROM calls WHERE (caller_id = ? OR callee_id = ?) AND status IN ('ringing','active')
     ORDER BY id DESC LIMIT 1",
    [$me['id'], $me['id']]
)->fetchColumn();
if ($curId) {
    $c = get_call_for_user((int)$curId, $me['id']);
    if ($c) {
        $call = ['id' => $c['id'], 'status' => $c['status'], 'role' => $c['role'], 'other_name' => $c['other_name']];
    }
}

// The most recent ended call whose chat is still open.
$chat = null;
$recentId = q(
    "SELECT id FROM calls WHERE (caller_id = ? OR callee_id = ?) AND status = 'ended'
       AND ended_at > NOW() - INTERVAL $ret MINUTE ORDER BY id DESC LIMIT 1",
    [$me['id'], $me['id']]
)->fetchColumn();
if ($recentId) {
    $c = get_call_for_user((int)$recentId, $me['id']);
    if ($c && $c['chat_open']) {
        $chat = ['id' => $c['id'], 'other_name' => $c['other_name'], 'secs_left' => $c['chat_secs_left']];
    }
}

// Optional: status of one specific call (used by the call room page).
$watch = null;
if (!empty($in['watch_call'])) {
    $w = get_call_for_user((int)$in['watch_call'], $me['id']);
    if ($w) {
        $watch = [
            'id' => $w['id'], 'status' => $w['status'], 'other_name' => $w['other_name'],
            'chat_open' => $w['chat_open'], 'chat_secs_left' => $w['chat_secs_left'],
        ];
    }
}

json_out(['me' => $me, 'contacts' => $contacts, 'call' => $call, 'chat' => $chat, 'watch' => $watch]);
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/api/call_start.php`**

```bash
cat > /var/www/ivs-poc/public/api/call_start.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$calleeId = (int)($in['callee_id'] ?? 0);
if ($calleeId <= 0 || $calleeId === (int)$me['id']) {
    json_err('Invalid contact.');
}
$callee = q('SELECT id, display_name, last_seen FROM users WHERE id = ?', [$calleeId])->fetch();
if (!$callee) {
    json_err('Contact not found.', 404);
}

expire_ringing();

// Already in a call?
$busy = q(
    "SELECT id, caller_id, callee_id FROM calls
     WHERE status IN ('ringing','active')
       AND (caller_id IN (?, ?) OR callee_id IN (?, ?)) LIMIT 1",
    [$me['id'], $calleeId, $me['id'], $calleeId]
)->fetch();
if ($busy) {
    if ((int)$busy['caller_id'] === (int)$me['id'] && (int)$busy['callee_id'] === $calleeId) {
        json_out(['call_id' => (int)$busy['id']]);   // double click: reuse the same call
    }
    json_err('You or the other person is already in a call.', 409);
}

// Must be online.
$win = (int)cfg('online_window');
$online = q(
    "SELECT 1 FROM users WHERE id = ? AND last_seen IS NOT NULL AND last_seen > NOW() - INTERVAL $win SECOND",
    [$calleeId]
)->fetchColumn();
if (!$online) {
    json_err($callee['display_name'] . ' is offline right now.', 409);
}

q("INSERT INTO calls (caller_id, callee_id, status, created_at) VALUES (?, ?, 'ringing', NOW())", [$me['id'], $calleeId]);
$callId = (int)db()->lastInsertId();

$stage = null;
try {
    $stage = ivs_create_stage("call-$callId");
    $room  = chat_create_room("call-$callId");
    q('UPDATE calls SET stage_arn = ?, chat_room_arn = ? WHERE id = ?', [$stage, $room, $callId]);
} catch (Throwable $e) {
    error_log('call_start AWS error: ' . $e->getMessage());
    if ($stage) {
        try { ivs_delete_stage($stage); } catch (Throwable $e2) {}
    }
    q('DELETE FROM calls WHERE id = ?', [$callId]);
    json_err('Could not start the call (AWS error). See the server error log.', 500);
}

json_out(['call_id' => $callId]);
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/api/call_accept.php`**

```bash
cat > /var/www/ivs-poc/public/api/call_accept.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();
expire_ringing();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call || $call['role'] !== 'callee') {
    json_err('Call not found.', 404);
}
if ($call['status'] !== 'ringing') {
    json_err('This call is no longer ringing.', 409);
}
q("UPDATE calls SET status = 'active', started_at = NOW() WHERE id = ? AND status = 'ringing'", [$call['id']]);
json_out(['call_id' => $call['id']]);
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/api/call_decline.php`**

```bash
cat > /var/www/ivs-poc/public/api/call_decline.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call || $call['role'] !== 'callee') {
    json_err('Call not found.', 404);
}
q("UPDATE calls SET status = 'declined', ended_at = NOW() WHERE id = ? AND status = 'ringing'", [$call['id']]);
json_out(['ok' => true]);
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/api/call_end.php`**

```bash
cat > /var/www/ivs-poc/public/api/call_end.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call) {
    json_err('Call not found.', 404);
}

if ($call['status'] === 'ringing') {
    // Caller cancelled before anyone answered: no chat window; cron removes the leftovers.
    q("UPDATE calls SET status = 'missed', ended_at = NOW() WHERE id = ? AND status = 'ringing'", [$call['id']]);
} else {
    end_call($call);
}
json_out(['ok' => true]);
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/api/call_tokens.php`**

```bash
cat > /var/www/ivs-poc/public/api/call_tokens.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call) {
    json_err('Call not found.', 404);
}

$uid  = 'u' . $me['id'];
$name = $me['display_name'];
$out  = [
    'status'     => $call['status'],
    'chat_ws'    => cfg('chat_ws'),
    'my_uid'     => $uid,
    'my_name'    => $name,
    'other_name' => $call['other_name'],
    'role'       => $call['role'],
];

try {
    if ($call['chat_open'] && $call['chat_room_arn']) {
        $out['chat_token'] = chat_token($call['chat_room_arn'], $uid, $name);
    }
    // The callee may only join the Stage after accepting.
    $mayJoin = $call['status'] === 'active' || ($call['status'] === 'ringing' && $call['role'] === 'caller');
    $chatOnly = (($in['only'] ?? '') === 'chat');   // chat reconnects do not need a new Stage token
    if (!$chatOnly && $mayJoin && $call['stage_arn']) {
        $out['stage_token'] = ivs_participant_token($call['stage_arn'], $uid, $name);
    }
} catch (Throwable $e) {
    error_log('call_tokens error: ' . $e->getMessage());
    json_err('Could not get tokens from AWS. See the server error log.', 500);
}

json_out($out);
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/api/screen_token.php`**

```bash
cat > /var/www/ivs-poc/public/api/screen_token.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call || $call['status'] !== 'active' || !$call['stage_arn']) {
    json_err('Screen share is only available during an active call.', 409);
}

try {
    // A second participant ("u1-screen") that publishes only the screen video.
    $token = ivs_participant_token($call['stage_arn'], 'u' . $me['id'] . '-screen', $me['display_name'] . ' (screen)', true);
} catch (Throwable $e) {
    error_log('screen_token error: ' . $e->getMessage());
    json_err('Could not get a screen-share token.', 500);
}
json_out(['stage_token' => $token]);
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/api/chat_save.php`**

```bash
cat > /var/www/ivs-poc/public/api/chat_save.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call || !$call['chat_open']) {
    json_err('Chat is closed for this call.', 409);
}
$body = trim((string)($in['body'] ?? ''));
if ($body === '' || mb_strlen($body) > 500) {
    json_err('Message must be 1 to 500 characters.');
}
q('INSERT INTO messages (call_id, sender_id, body, created_at) VALUES (?, ?, ?, NOW())', [$call['id'], $me['id'], $body]);
json_out(['ok' => true]);
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/api/chat_history.php`**

```bash
cat > /var/www/ivs-poc/public/api/chat_history.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call || !$call['chat_open']) {
    json_out(['messages' => [], 'chat_open' => false]);
}
$rows = q(
    'SELECT m.id, m.sender_id, u.display_name AS name, m.body, UNIX_TIMESTAMP(m.created_at) AS ts
     FROM messages m JOIN users u ON u.id = m.sender_id
     WHERE m.call_id = ? ORDER BY m.id ASC',
    [$call['id']]
)->fetchAll();

foreach ($rows as &$r) {
    $r['id']        = (int)$r['id'];
    $r['sender_id'] = (int)$r['sender_id'];
    $r['ts']        = (int)$r['ts'];
}
unset($r);
json_out(['messages' => $rows, 'chat_open' => true]);
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/api/logout.php`**

```bash
cat > /var/www/ivs-poc/public/api/logout.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && csrf_valid()) {
    $_SESSION = [];
    session_destroy();
}
header('Location: /index.php');
exit;
IVSPOC_EOF
```

## C.4 Pages (login, lobby, call room)

**`/var/www/ivs-poc/public/index.php`**

```bash
cat > /var/www/ivs-poc/public/index.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

if (current_user()) {
    header('Location: /lobby.php');
    exit;
}

$error = '';

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    if (!csrf_valid()) {
        $error = 'Your session expired. Please try again.';
    } else {
        $email = strtolower(trim((string)($_POST['email'] ?? '')));
        $pass  = (string)($_POST['password'] ?? '');
        $u     = q('SELECT * FROM users WHERE email = ?', [$email])->fetch();

        if (!$u) {
            usleep(400000);
            $error = 'Invalid email or password.';
        } else {
            $locked = (bool)(int)q('SELECT (locked_until IS NOT NULL AND locked_until > NOW()) FROM users WHERE id = ?', [$u['id']])->fetchColumn();
            if ($locked) {
                $error = 'Too many failed attempts. Please try again in a few minutes.';
            } elseif (password_verify($pass, $u['password_hash'])) {
                q('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', [$u['id']]);
                session_regenerate_id(true);
                $_SESSION['uid']  = (int)$u['id'];
                $_SESSION['csrf'] = bin2hex(random_bytes(32));
                header('Location: /lobby.php');
                exit;
            } else {
                $fails = (int)$u['failed_logins'] + 1;
                if ($fails >= 5) {
                    q('UPDATE users SET failed_logins = 0, locked_until = NOW() + INTERVAL 5 MINUTE WHERE id = ?', [$u['id']]);
                } else {
                    q('UPDATE users SET failed_logins = ? WHERE id = ?', [$fails, $u['id']]);
                }
                usleep(400000);
                $error = 'Invalid email or password.';
            }
        }
    }
}
$csrf = csrf_token();
?>
<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in · IVS Meet</title>
  <meta name="csrf" content="<?= h($csrf) ?>">
  <script src="/assets/js/theme.js"></script>
  <link rel="stylesheet" href="/assets/css/app.css">
</head>
<body class="auth-page">
  <button class="icon-btn theme-toggle" id="themeBtn" aria-label="Toggle theme" title="Toggle theme"></button>
  <main class="auth-card">
    <div class="brand brand-lg"><span class="brand-mark"></span><span>IVS <b>Meet</b></span></div>
    <p class="muted center">Private 1:1 video calls and chat</p>

    <?php if ($error): ?>
      <div class="alert"><?= h($error) ?></div>
    <?php endif; ?>

    <form method="post" autocomplete="on">
      <input type="hidden" name="_csrf" value="<?= h($csrf) ?>">
      <label class="field">
        <span>Email</span>
        <input type="email" name="email" required autofocus autocomplete="username" placeholder="you@company.com">
      </label>
      <label class="field">
        <span>Password</span>
        <input type="password" name="password" required autocomplete="current-password" placeholder="••••••••">
      </label>
      <button class="btn btn-gold btn-block" type="submit">Sign in</button>
    </form>
    <p class="muted center small">Internal proof of concept · Amazon IVS</p>
  </main>
</body>
</html>
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/lobby.php`**

```bash
cat > /var/www/ivs-poc/public/lobby.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

$me   = require_login_page();
$csrf = csrf_token();
?>
<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Lobby · IVS Meet</title>
  <meta name="csrf" content="<?= h($csrf) ?>">
  <script src="/assets/js/theme.js"></script>
  <link rel="stylesheet" href="/assets/css/app.css">
</head>
<body>
  <header class="topbar">
    <div class="brand"><span class="brand-mark"></span><span>IVS <b>Meet</b></span></div>
    <div class="topbar-right">
      <span class="user-chip"><span class="avatar sm"><?= h(mb_strtoupper(mb_substr($me['display_name'], 0, 1))) ?></span><?= h($me['display_name']) ?></span>
      <button class="icon-btn" id="themeBtn" aria-label="Toggle theme" title="Toggle theme"></button>
      <form method="post" action="/api/logout.php" class="inline">
        <input type="hidden" name="_csrf" value="<?= h($csrf) ?>">
        <button class="btn btn-ghost" type="submit">Sign out</button>
      </form>
    </div>
  </header>

  <main class="container">
    <div id="banner" class="banner" hidden></div>

    <section class="card">
      <h2>Contacts</h2>
      <p class="muted">Start a call with anyone who shows as online.</p>
      <ul id="contacts" class="contacts"><li class="muted">Loading…</li></ul>
    </section>

    <section class="card" id="chatCard" hidden>
      <h2>Recent chat</h2>
      <p class="muted" id="chatCardText"></p>
      <a class="btn btn-violet" id="chatCardLink" href="#">Open chat</a>
    </section>
  </main>

  <!-- Incoming call dialog -->
  <div id="incoming" class="modal" hidden>
    <div class="modal-card">
      <div class="avatar xl pulse" id="incAvatar">?</div>
      <h3 id="incName">Incoming call</h3>
      <p class="muted">is calling you…</p>
      <div class="row center-row">
        <button class="btn btn-danger" id="btnDecline">Decline</button>
        <button class="btn btn-gold" id="btnAccept">Accept</button>
      </div>
    </div>
  </div>

  <script src="/assets/js/common.js"></script>
  <script src="/assets/js/lobby.js"></script>
</body>
</html>
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/room.php`**

```bash
cat > /var/www/ivs-poc/public/room.php <<'IVSPOC_EOF'
<?php
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

$me     = require_login_page();
$csrf   = csrf_token();
$callId = (int)($_GET['call'] ?? 0);
$call   = $callId ? get_call_for_user($callId, (int)$me['id']) : null;

if (!$call) {
    header('Location: /lobby.php');
    exit;
}
?>
<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Call · IVS Meet</title>
  <meta name="csrf" content="<?= h($csrf) ?>">
  <script src="/assets/js/theme.js"></script>
  <link rel="stylesheet" href="/assets/css/app.css">
</head>
<body class="room-page">
  <header class="topbar">
    <div class="brand"><span class="brand-mark"></span><span>IVS <b>Meet</b></span></div>
    <div class="call-title"><span id="callTitle">Call with <?= h($call['other_name']) ?></span><span id="timer" class="timer" hidden>00:00</span></div>
    <div class="topbar-right">
      <span id="netBadge" class="net-badge" hidden></span>
      <a id="backLink" class="btn btn-ghost" href="/lobby.php" hidden>Back to lobby</a>
      <button class="icon-btn" id="themeBtn" aria-label="Toggle theme" title="Toggle theme"></button>
    </div>
  </header>

  <div class="room-body" id="roomBody">
    <!-- Step 1: device check -->
    <section id="prejoin" class="prejoin" hidden>
      <div class="card prejoin-card">
        <h2>Check your camera and microphone</h2>
        <p class="muted">Speak and watch the level bar. If you can see yourself and the bar moves, you are ready.</p>
        <div class="pre-grid">
          <div class="pre-video"><video id="preVideo" autoplay playsinline muted></video><div id="preNoCam" class="pre-nocam" hidden>No camera</div></div>
          <div class="pre-form">
            <label class="field"><span>Camera</span><select id="selCam"></select></label>
            <label class="field"><span>Microphone</span><select id="selMic"></select></label>
            <label class="field" id="spkRow"><span>Speaker</span><select id="selSpk"></select></label>
            <div class="field"><span>Microphone level</span><div class="meter"><div id="meterBar"></div></div></div>
            <div class="row">
              <button class="btn btn-ghost" id="btnTone" type="button">Play test sound</button>
            </div>
            <div id="preError" class="alert" hidden></div>
            <div class="row">
              <a class="btn btn-ghost" href="/lobby.php" id="btnBack">Back to lobby</a>
              <button class="btn btn-gold" id="btnJoin" type="button" disabled>Join call</button>
            </div>
          </div>
        </div>
      </div>
      <audio id="toneAudio" hidden></audio>
    </section>

    <!-- Step 2: the call -->
    <section id="callView" class="call-view" hidden>
      <div id="tiles" class="tiles"></div>
      <div id="waiting" class="waiting" hidden></div>
      <div id="shareBanner" class="share-banner" hidden>You are sharing your screen</div>
      <div id="reactions" class="reactions"></div>
      <div id="overlay" class="overlay" hidden>
        <div class="overlay-card">
          <div class="avatar xl pulse" id="ovAvatar">?</div>
          <h3 id="ovTitle"></h3>
          <p class="muted" id="ovText"></p>
          <div class="row center-row" id="ovActions"></div>
        </div>
      </div>
    </section>

    <!-- Chat -->
    <aside id="chatPanel" class="chat" hidden>
      <div class="chat-head">
        <b>Chat</b>
        <span id="chatInfo" class="muted small"></span>
        <button class="icon-btn" id="chatClose" aria-label="Close chat">✕</button>
      </div>
      <div id="chatList" class="chat-list"></div>
      <form id="chatForm" class="chat-form" autocomplete="off">
        <input id="chatInput" maxlength="500" placeholder="Type a message…">
        <button class="btn btn-gold" type="submit">Send</button>
      </form>
    </aside>
  </div>

  <!-- Control bar -->
  <footer id="controls" class="controls" hidden>
    <button class="ctl" id="btnMic" title="Mute / unmute"></button>
    <button class="ctl" id="btnCam" title="Camera on / off"></button>
    <button class="ctl" id="btnShare" title="Share your screen"></button>
    <div class="ctl-wrap">
      <button class="ctl" id="btnEmoji" title="Reactions"></button>
      <div id="emojiPop" class="emoji-pop" hidden></div>
    </div>
    <button class="ctl" id="btnHand" title="Raise hand">✋</button>
    <button class="ctl" id="btnChat" title="Chat"><span id="chatBadge" class="badge" hidden>0</span></button>
    <button class="ctl ctl-end" id="btnEnd" title="End call"></button>
  </footer>

  <script>
    window.CALL_ID = <?= (int)$call['id'] ?>;
    window.CALL_BOOT = <?= json_encode([
        'status'         => $call['status'],
        'role'           => $call['role'],
        'other_name'     => $call['other_name'],
        'chat_open'      => $call['chat_open'],
        'chat_secs_left' => $call['chat_secs_left'],
        'me'             => ['uid' => 'u' . $me['id'], 'id' => (int)$me['id'], 'name' => $me['display_name']],
    ]) ?>;
  </script>
  <script src="https://web-broadcast.live-video.net/1.36.0/amazon-ivs-web-broadcast.js"></script>
  <script src="/assets/js/common.js"></script>
  <script src="/assets/js/room.js"></script>
</body>
</html>
IVSPOC_EOF
```

## C.5 JavaScript

**`/var/www/ivs-poc/public/assets/js/theme.js`**

```bash
cat > /var/www/ivs-poc/public/assets/js/theme.js <<'IVSPOC_EOF'
// Applies the saved theme immediately (no flash) and wires the toggle button once the DOM exists.
(function () {
  var KEY = 'ivs-theme';
  function get() {
    try { return localStorage.getItem(KEY) || 'dark'; } catch (e) { return 'dark'; }
  }
  function apply(t) {
    document.documentElement.setAttribute('data-theme', t);
    var b = document.getElementById('themeBtn');
    if (b) b.textContent = t === 'dark' ? '☀' : '☾';
  }
  apply(get());
  document.addEventListener('DOMContentLoaded', function () {
    apply(get());
    var b = document.getElementById('themeBtn');
    if (!b) return;
    b.addEventListener('click', function () {
      var next = get() === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch (e) {}
      apply(next);
    });
  });
})();
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/assets/js/common.js`**

```bash
cat > /var/www/ivs-poc/public/assets/js/common.js <<'IVSPOC_EOF'
// Shared helpers: CSRF-protected JSON API calls, toasts, initials.
(function () {
  var meta = document.querySelector('meta[name="csrf"]');
  window.CSRF = meta ? meta.content : '';

  window.api = async function (url, body) {
    var res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.CSRF },
      body: JSON.stringify(body || {})
    });
    var data = {};
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) {
      if (res.status === 401) { location.href = '/index.php'; }
      throw new Error(data.error || ('Request failed (' + res.status + ')'));
    }
    return data;
  };

  window.toast = function (msg, ms) {
    var box = document.getElementById('toasts');
    if (!box) {
      box = document.createElement('div');
      box.id = 'toasts';
      document.body.appendChild(box);
    }
    var t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(function () { t.classList.add('out'); }, (ms || 3500) - 300);
    setTimeout(function () { t.remove(); }, ms || 3500);
  };

  window.initials = function (name) {
    return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join('');
  };

  window.fmtClock = function (secs) {
    secs = Math.max(0, Math.floor(secs));
    var m = Math.floor(secs / 60), s = secs % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  };
})();
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/assets/js/lobby.js`**

```bash
cat > /var/www/ivs-poc/public/assets/js/lobby.js <<'IVSPOC_EOF'
// Lobby: presence heartbeat, contact list, incoming call dialog, rejoin banner, recent chat.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var busy = false;
  var lastCall = null;
  var audioCtx = null;
  var ringTimer = null;
  var baseTitle = document.title;

  // ---- ringtone (generated, no audio file needed) ----
  function beep(freq, start, dur) {
    var o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, audioCtx.currentTime + start);
    g.gain.exponentialRampToValueAtTime(0.25, audioCtx.currentTime + start + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + start + dur);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(audioCtx.currentTime + start); o.stop(audioCtx.currentTime + start + dur + 0.05);
  }
  function ringOnce() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      beep(880, 0, 0.35); beep(660, 0.45, 0.35);
    } catch (e) {}
  }
  function startRinging() {
    if (ringTimer) return;
    ringOnce();
    ringTimer = setInterval(ringOnce, 2200);
    document.title = '📞 Incoming call · IVS Meet';
  }
  function stopRinging() {
    if (ringTimer) { clearInterval(ringTimer); ringTimer = null; }
    document.title = baseTitle;
  }
  // Browsers only allow sound after a click; resume on the first interaction.
  document.addEventListener('click', function () { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); });

  // ---- rendering ----
  function renderContacts(d) {
    var ul = $('contacts');
    ul.innerHTML = '';
    if (!d.contacts.length) { ul.innerHTML = '<li class="muted">No contacts yet.</li>'; return; }
    d.contacts.forEach(function (c) {
      var li = document.createElement('li');
      li.className = 'contact';
      li.innerHTML =
        '<span class="avatar">' + initials(c.name) + '<i class="dot ' + (c.online ? 'on' : 'off') + '"></i></span>' +
        '<span class="contact-main"><b></b><small>' + (c.online ? 'Online' : 'Offline') + '</small></span>';
      li.querySelector('b').textContent = c.name;
      var btn = document.createElement('button');
      btn.className = 'btn btn-gold';
      btn.textContent = 'Call';
      btn.disabled = !c.online || !!d.call || busy;
      btn.title = d.call ? 'Finish your current call first' : (c.online ? 'Start a call' : 'Offline');
      btn.addEventListener('click', function () { startCall(c.id, btn); });
      li.appendChild(btn);
      ul.appendChild(li);
    });
  }

  function renderBanner(d) {
    var b = $('banner');
    var c = d.call;
    if (!c || (c.status === 'ringing' && c.role === 'callee')) { b.hidden = true; return; }
    b.hidden = false;
    var text = c.status === 'ringing' ? ('Calling ' + c.other_name + '…') : ('Call in progress with ' + c.other_name);
    b.innerHTML = '<span></span><a class="btn btn-gold" href="/room.php?call=' + c.id + '">' +
      (c.status === 'ringing' ? 'Return to call' : 'Rejoin call') + '</a>';
    b.firstChild.textContent = text;
  }

  var chatCountdown = null;
  function renderChat(d) {
    var card = $('chatCard');
    if (!d.chat || (d.call)) { card.hidden = true; return; }
    card.hidden = false;
    $('chatCardLink').href = '/room.php?call=' + d.chat.id;
    var left = d.chat.secs_left;
    $('chatCardText').textContent = 'Your chat with ' + d.chat.other_name + ' stays open for ' + fmtClock(left) + ' more.';
  }

  function renderIncoming(d) {
    var c = d.call;
    var show = c && c.status === 'ringing' && c.role === 'callee';
    $('incoming').hidden = !show;
    if (show) {
      $('incName').textContent = c.other_name;
      $('incAvatar').textContent = initials(c.other_name);
      $('btnAccept').onclick = function () { answer(c.id, true); };
      $('btnDecline').onclick = function () { answer(c.id, false); };
      startRinging();
    } else {
      stopRinging();
    }
  }

  async function startCall(id, btn) {
    busy = true; btn.disabled = true; btn.textContent = 'Calling…';
    try {
      var r = await api('/api/call_start.php', { callee_id: id });
      location.href = '/room.php?call=' + r.call_id;
    } catch (e) {
      busy = false; btn.textContent = 'Call';
      toast(e.message);
      tick();
    }
  }

  async function answer(callId, accept) {
    stopRinging();
    $('btnAccept').disabled = $('btnDecline').disabled = true;
    try {
      if (accept) {
        await api('/api/call_accept.php', { call_id: callId });
        location.href = '/room.php?call=' + callId;
      } else {
        await api('/api/call_decline.php', { call_id: callId });
        $('btnAccept').disabled = $('btnDecline').disabled = false;
        tick();
      }
    } catch (e) {
      toast(e.message);
      $('btnAccept').disabled = $('btnDecline').disabled = false;
      tick();
    }
  }

  async function tick() {
    try {
      var d = await api('/api/heartbeat.php', {});
      lastCall = d.call;
      renderContacts(d);
      renderBanner(d);
      renderChat(d);
      renderIncoming(d);
    } catch (e) { /* transient network error: try again on the next tick */ }
  }

  tick();
  setInterval(tick, 3000);
})();
IVSPOC_EOF
```

**`/var/www/ivs-poc/public/assets/js/room.js`**

```bash
cat > /var/www/ivs-poc/public/assets/js/room.js <<'IVSPOC_EOF'
// Call room: device check, IVS Stage (video/audio), IVS Chat (text, reactions, hand), screen share.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var CALL_ID = window.CALL_ID;
  var BOOT = window.CALL_BOOT;
  var SDK = window.IVSBroadcastClient || {};
  var Stage = SDK.Stage, LocalStageStream = SDK.LocalStageStream;
  var SubscribeType = SDK.SubscribeType, StageEvents = SDK.StageEvents;

  var EMOJIS = ['👍', '👏', '❤️', '😂', '🎉', '😮'];
  var ICON = {
    mic: '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>',
    micOff: '<line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>',
    cam: '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>',
    camOff: '<path d="M16 16v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m5.66 0H14a2 2 0 0 1 2 2v3.34l1 1L23 7v10"/><line x1="1" y1="1" x2="23" y2="23"/>',
    screen: '<rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>',
    smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    end: '<path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/><line x1="23" y1="1" x2="1" y2="23"/>'
  };
  function svg(inner) {
    return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + inner + '</svg>';
  }

  var S = {
    me: BOOT.me, other: BOOT.other_name, status: BOOT.status, role: BOOT.role,
    cam: null, localAudio: null, localVideo: null,
    hasMic: false, hasCam: false, micOn: true, camOn: true, hand: false,
    stage: null, screen: null, tiles: {}, remoteTileId: null,
    ws: null, wsUrl: '', chatWanted: false, chatVisible: false, unread: 0,
    peer: { mic: true, cam: true, hand: false },
    joined: false, ended: false, iCancelled: false,
    spk: '', preCtx: null, meterSrc: null, meterRaf: 0,
    timerStart: 0, timerInt: null, chatTimer: null
  };

  // ---------- small helpers ----------
  function show(id) { $(id).hidden = false; }
  function hide(id) { $(id).hidden = true; }
  function pUid(p) {
    return p.userId || (p.attributes && p.attributes.uid) || (p.info && p.info.userInfo && p.info.userInfo.userId) || '';
  }
  function pIsScreen(p) {
    return (p.attributes && p.attributes.screen === '1') || /-screen$/.test(pUid(p));
  }
  function applySink(el) {
    if (S.spk && el && typeof el.setSinkId === 'function') el.setSinkId(S.spk).catch(function () {});
  }
  function friendlyMediaError(e) {
    var n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Permission was blocked. Allow camera and microphone in the browser address bar, then reload this page.';
    if (n === 'NotFoundError') return 'No camera or microphone was found.';
    if (n === 'NotReadableError') return 'Your camera or microphone is being used by another application.';
    return (e && e.message) || 'Could not access the camera or microphone.';
  }
  function preError(msg) {
    var el = $('preError');
    el.textContent = msg;
    el.hidden = !msg;
  }

  // ---------- overlay ----------
  function showOverlay(o) {
    show('overlay');
    $('ovAvatar').textContent = initials(o.avatar || '');
    $('ovAvatar').classList.toggle('pulse', !!o.pulse);
    $('ovTitle').textContent = o.title || '';
    $('ovText').textContent = o.text || '';
    var box = $('ovActions');
    box.innerHTML = '';
    (o.actions || []).forEach(function (a) {
      var b = document.createElement(a.href ? 'a' : 'button');
      b.className = 'btn ' + (a.cls || 'btn-gold');
      b.textContent = a.label;
      if (a.href) b.href = a.href; else b.onclick = a.onClick;
      box.appendChild(b);
    });
  }
  function hideOverlay() { hide('overlay'); }

  // ---------- pre-join device check ----------
  async function initPrejoin() {
    show('prejoin');
    if (!SDK.Stage) { preError('Could not load the IVS video library. Check your network and reload.'); return; }
    if (!window.isSecureContext) {
      preError('This page is not secure (HTTPS), so the browser blocks the camera and microphone. Open the site with https:// and accept the certificate warning.');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      preError('This browser cannot use the camera or microphone. Open the site over HTTPS in a current browser.');
      return;
    }
    if (!('setSinkId' in HTMLMediaElement.prototype)) hide('spkRow');
    $('selCam').onchange = openPreview;
    $('selMic').onchange = openPreview;
    $('selSpk').onchange = function () { S.spk = $('selSpk').value; applySink($('toneAudio')); };
    $('btnTone').onclick = playTone;
    $('btnJoin').onclick = joinCall;
    $('btnBack').onclick = function (e) {
      if (S.status === 'ringing' && S.role === 'caller') {
        e.preventDefault();
        api('/api/call_end.php', { call_id: CALL_ID }).catch(function () {}).then(function () { location.href = '/lobby.php'; });
      }
    };
    await openPreview();
  }

  function stopPreviewTracks() {
    if (S.cam) S.cam.getTracks().forEach(function (t) { t.stop(); });
    S.cam = null;
    stopMeter();
  }

  async function openPreview() {
    stopPreviewTracks();
    preError('');
    $('btnJoin').disabled = true;
    var camId = $('selCam').value, micId = $('selMic').value;
    var audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (micId) audio.deviceId = { exact: micId };
    var video = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
    if (camId) video.deviceId = { exact: camId };

    var stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audio, video: video });
      $('preNoCam').hidden = true;
    } catch (e1) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: audio, video: false });
        $('preNoCam').hidden = false;
        preError('No camera is available. You can still join with audio only.');
      } catch (e2) {
        preError(friendlyMediaError(e2));
        return;
      }
    }
    S.cam = stream;
    $('preVideo').srcObject = stream;
    await fillDevices(stream);
    startMeter(stream);
    $('btnJoin').disabled = false;
  }

  function fill(sel, list, current) {
    sel.innerHTML = '';
    list.forEach(function (d, i) {
      var o = document.createElement('option');
      o.value = d.deviceId;
      o.textContent = d.label || (sel.id + ' ' + (i + 1));
      if (d.deviceId === current) o.selected = true;
      sel.appendChild(o);
    });
  }
  function trackDevice(t) { return t && t.getSettings ? t.getSettings().deviceId : ''; }
  async function fillDevices(stream) {
    var devs = await navigator.mediaDevices.enumerateDevices();
    fill($('selCam'), devs.filter(function (d) { return d.kind === 'videoinput'; }), trackDevice(stream.getVideoTracks()[0]));
    fill($('selMic'), devs.filter(function (d) { return d.kind === 'audioinput'; }), trackDevice(stream.getAudioTracks()[0]));
    fill($('selSpk'), devs.filter(function (d) { return d.kind === 'audiooutput'; }), S.spk);
    if (!S.spk && $('selSpk').value) S.spk = $('selSpk').value;
  }

  function audioCtx() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!S.preCtx) S.preCtx = new Ctx();
    if (S.preCtx.state === 'suspended') S.preCtx.resume();
    return S.preCtx;
  }
  document.addEventListener('click', function () { if (S.preCtx && S.preCtx.state === 'suspended') S.preCtx.resume(); });

  function startMeter(stream) {
    stopMeter();
    if (!stream.getAudioTracks().length) return;
    try {
      var ctx = audioCtx();
      var src = ctx.createMediaStreamSource(stream);
      var an = ctx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);              // analyser is not connected to speakers, so there is no feedback
      S.meterSrc = src;
      var buf = new Uint8Array(an.fftSize);
      (function loop() {
        an.getByteTimeDomainData(buf);
        var sum = 0;
        for (var i = 0; i < buf.length; i++) { var v = (buf[i] - 128) / 128; sum += v * v; }
        var rms = Math.sqrt(sum / buf.length);
        $('meterBar').style.width = Math.min(100, Math.round(rms * 400)) + '%';
        S.meterRaf = requestAnimationFrame(loop);
      })();
    } catch (e) { /* meter is optional */ }
  }
  function stopMeter() {
    cancelAnimationFrame(S.meterRaf);
    if (S.meterSrc) { try { S.meterSrc.disconnect(); } catch (e) {} S.meterSrc = null; }
    var bar = $('meterBar');
    if (bar) bar.style.width = '0%';
  }

  function playTone() {
    var ctx = audioCtx();
    var dest = ctx.createMediaStreamDestination();
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = 440; g.gain.value = 0.2;
    o.connect(g); g.connect(dest);
    var a = $('toneAudio');
    a.srcObject = dest.stream;
    applySink(a);
    a.play().catch(function () {});
    o.start();
    setTimeout(function () { o.stop(); a.pause(); a.srcObject = null; }, 800);
  }

  // ---------- join ----------
  async function joinCall() {
    var btn = $('btnJoin');
    btn.disabled = true; btn.textContent = 'Joining…';
    audioCtx();
    stopMeter();
    var tok;
    try {
      tok = await api('/api/call_tokens.php', { call_id: CALL_ID });
    } catch (e) {
      preError(e.message); btn.disabled = false; btn.textContent = 'Join call'; return;
    }
    if (!tok.stage_token) {
      preError('This call is no longer active.');
      heartbeat();
      return;
    }
    S.me = { uid: tok.my_uid, id: BOOT.me.id, name: tok.my_name };
    S.other = tok.other_name;
    S.status = tok.status;
    S.wsUrl = tok.chat_ws;

    var aT = S.cam.getAudioTracks()[0], vT = S.cam.getVideoTracks()[0];
    S.hasMic = !!aT; S.hasCam = !!vT;
    S.localAudio = aT ? new LocalStageStream(aT) : null;
    S.localVideo = vT ? new LocalStageStream(vT) : null;

    hide('prejoin');
    show('callView');
    show('controls');
    buildSelfTile();
    updateCtl();

    try {
      await joinStage(tok.stage_token);
      S.joined = true;
    } catch (e) {
      toast('Could not join the call: ' + e.message, 6000);
      showOverlay({
        title: 'Could not join', text: e.message, avatar: S.other,
        actions: [{ label: 'Try again', onClick: function () { location.reload(); } }, { label: 'Back to lobby', href: '/lobby.php', cls: 'btn-ghost' }]
      });
      return;
    }

    S.chatWanted = true;
    loadHistory().then(function () { connectChat(tok.chat_token); });
    updateWaiting();
    handleStatus(S.status);
  }

  async function joinStage(token) {
    var strategy = {
      stageStreamsToPublish: function () { return [S.localAudio, S.localVideo].filter(Boolean); },
      shouldPublishParticipant: function () { return true; },
      shouldSubscribeToParticipant: function (p) {
        // Do not play back my own screen share to myself.
        return pUid(p) === S.me.uid + '-screen' ? SubscribeType.NONE : SubscribeType.AUDIO_VIDEO;
      }
    };
    var stage = new Stage(token, strategy);
    stage.on(StageEvents.STAGE_PARTICIPANT_STREAMS_ADDED, onStreamsAdded);
    stage.on(StageEvents.STAGE_PARTICIPANT_STREAMS_REMOVED, onStreamsRemoved);
    stage.on(StageEvents.STAGE_PARTICIPANT_LEFT, function (p) { removeTile(p.id); });
    stage.on(StageEvents.STAGE_PARTICIPANT_JOINED, function (p) { if (!p.isLocal) setTimeout(sendMedia, 1000); });
    stage.on(StageEvents.STAGE_CONNECTION_STATE_CHANGED, onConn);
    S.stage = stage;
    await stage.join();
  }

  function onConn(state) {
    var s = String(state).toLowerCase();
    var badge = $('netBadge');
    if (s === 'connected') { badge.hidden = true; return; }
    badge.hidden = false;
    badge.textContent = s === 'connecting' ? 'Connecting…' : 'Connection lost';
    badge.className = 'net-badge ' + (s === 'connecting' ? 'warn' : 'bad');
  }

  // ---------- tiles ----------
  function ensureTile(key, opts) {
    if (S.tiles[key]) return S.tiles[key];
    var el = document.createElement('div');
    el.className = 'tile' + (opts.isScreen ? ' screen' : '') + (opts.isSelf ? ' self' : '');
    el.innerHTML = '<video autoplay playsinline></video><div class="avatar xl"></div>' +
      '<div class="tlabel"><span class="tname"></span><span class="tstat"></span></div>';
    var v = el.querySelector('video');
    if (opts.isSelf) { v.muted = true; v.classList.add('mirror'); }
    el.querySelector('.avatar').textContent = initials(opts.name);
    el.querySelector('.tname').textContent = opts.isSelf ? 'You' : opts.name;
    $('tiles').appendChild(el);
    var t = { el: el, video: v, media: new MediaStream(), opts: opts };
    v.srcObject = t.media;
    if (!opts.isSelf) applySink(v);
    S.tiles[key] = t;
    layoutTiles();
    return t;
  }

  function buildSelfTile() {
    var t = ensureTile('self', { name: S.me.name, isSelf: true });
    S.cam.getVideoTracks().forEach(function (tr) { t.media.addTrack(tr); });
    t.video.play().catch(function () {});
    updateTile('self');
  }

  function layoutTiles() {
    var keys = Object.keys(S.tiles);
    var hasScreen = keys.some(function (k) { return S.tiles[k].opts.isScreen; });
    var tiles = $('tiles');
    tiles.classList.toggle('has-screen', hasScreen);
    tiles.setAttribute('data-n', String(keys.length));
  }

  function updateTile(key) {
    var t = S.tiles[key];
    if (!t) return;
    var noVideo, stat = '';
    if (t.opts.isSelf) {
      noVideo = !S.hasCam || !S.camOn;
      if (!S.micOn) stat += '🔇 ';
      if (S.hand) stat += '✋';
    } else if (t.opts.isScreen) {
      noVideo = t.media.getVideoTracks().length === 0;
    } else {
      noVideo = t.media.getVideoTracks().length === 0 || !S.peer.cam;
      if (!S.peer.mic) stat += '🔇 ';
      if (S.peer.hand) stat += '✋';
    }
    t.el.classList.toggle('novideo', !!noVideo);
    t.el.querySelector('.tstat').textContent = stat;
  }

  function onStreamsAdded(p, streams) {
    if (p.isLocal) return;
    var isScreen = pIsScreen(p);
    var name = (p.attributes && p.attributes.displayName) || S.other;
    var t = ensureTile(p.id, { name: name, isScreen: isScreen });
    streams.forEach(function (s) { if (s.mediaStreamTrack) t.media.addTrack(s.mediaStreamTrack); });
    t.video.play().catch(function () {});
    if (!isScreen) S.remoteTileId = p.id;
    updateTile(p.id);
    updateWaiting();
  }

  function onStreamsRemoved(p, streams) {
    var t = S.tiles[p.id];
    if (!t) return;
    streams.forEach(function (s) { if (s.mediaStreamTrack) t.media.removeTrack(s.mediaStreamTrack); });
    updateTile(p.id);
  }

  function removeTile(id) {
    var t = S.tiles[id];
    if (!t) return;
    t.el.remove();
    delete S.tiles[id];
    if (S.remoteTileId === id) S.remoteTileId = null;
    layoutTiles();
    updateWaiting();
  }

  function updateWaiting() {
    var hasRemote = Object.keys(S.tiles).some(function (k) { return k !== 'self' && !S.tiles[k].opts.isScreen; });
    var w = $('waiting');
    w.hidden = hasRemote || !S.joined || S.status !== 'active';
    w.textContent = 'Waiting for ' + S.other + ' to join…';
  }

  // ---------- controls ----------
  function updateCtl() {
    $('btnMic').innerHTML = svg(S.micOn ? ICON.mic : ICON.micOff);
    $('btnMic').classList.toggle('off', !S.micOn);
    $('btnMic').disabled = !S.hasMic;
    $('btnCam').innerHTML = svg(S.camOn && S.hasCam ? ICON.cam : ICON.camOff);
    $('btnCam').classList.toggle('off', !S.camOn || !S.hasCam);
    $('btnCam').disabled = !S.hasCam;
    $('btnShare').innerHTML = svg(ICON.screen);
    $('btnShare').classList.toggle('on', !!S.screen);
    $('btnEmoji').innerHTML = svg(ICON.smile);
    $('btnHand').classList.toggle('on', S.hand);
    var badge = $('chatBadge');
    $('btnChat').innerHTML = svg(ICON.chat);
    $('btnChat').appendChild(badge);
    badge.hidden = S.unread === 0;
    badge.textContent = String(S.unread);
    $('btnChat').classList.toggle('on', S.chatVisible);
    $('btnEnd').innerHTML = svg(ICON.end);
  }

  function wireControls() {
    $('btnMic').onclick = function () {
      if (!S.localAudio) return;
      S.micOn = !S.micOn;
      S.localAudio.setMuted(!S.micOn);
      updateCtl(); updateTile('self'); sendMedia();
    };
    $('btnCam').onclick = function () {
      if (!S.localVideo) return;
      S.camOn = !S.camOn;
      S.localVideo.setMuted(!S.camOn);
      updateCtl(); updateTile('self'); sendMedia();
    };
    $('btnShare').onclick = function () { if (S.screen) stopShare(); else startShare(); };
    $('btnHand').onclick = function () {
      S.hand = !S.hand;
      updateCtl(); updateTile('self'); sendMedia();
      toast(S.hand ? 'Your hand is raised' : 'Hand lowered', 1800);
    };
    $('btnChat').onclick = function () { setChatVisible(!S.chatVisible); };
    $('chatClose').onclick = function () { if (!document.body.classList.contains('chat-only')) setChatVisible(false); };
    $('btnEnd').onclick = endCall;

    var pop = $('emojiPop');
    EMOJIS.forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = e;
      b.onclick = function () { chatSend(e, { type: 'reaction' }); pop.hidden = true; };
      pop.appendChild(b);
    });
    $('btnEmoji').onclick = function (ev) { ev.stopPropagation(); pop.hidden = !pop.hidden; };
    document.addEventListener('click', function () { pop.hidden = true; });
  }

  async function endCall() {
    if (S.status === 'ringing' && S.role === 'caller') S.iCancelled = true;
    $('btnEnd').disabled = true;
    try { await api('/api/call_end.php', { call_id: CALL_ID }); } catch (e) { toast(e.message); }
    heartbeat();
  }

  // ---------- screen share ----------
  async function startShare() {
    if (!navigator.mediaDevices.getDisplayMedia) { toast('Screen sharing is not supported in this browser.'); return; }
    var disp;
    try {
      // IVS Real-Time limits width x height to 1280 x 720.
      disp = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15 } },
        audio: false
      });
    } catch (e) { return; }   // user cancelled the picker
    var track = disp.getVideoTracks()[0];
    try {
      var r = await api('/api/screen_token.php', { call_id: CALL_ID });
      var ls = new LocalStageStream(track);
      var st = new Stage(r.stage_token, {
        stageStreamsToPublish: function () { return [ls]; },
        shouldPublishParticipant: function () { return true; },
        shouldSubscribeToParticipant: function () { return SubscribeType.NONE; }
      });
      await st.join();
      S.screen = { stage: st, track: track };
      track.addEventListener('ended', stopShare);
      show('shareBanner');
      updateCtl();
    } catch (e) {
      track.stop();
      toast('Could not start screen share: ' + e.message, 5000);
    }
  }
  function stopShare() {
    if (!S.screen) return;
    var s = S.screen;
    S.screen = null;
    try { s.stage.leave(); } catch (e) {}
    try { s.track.stop(); } catch (e) {}
    hide('shareBanner');
    updateCtl();
  }

  // ---------- chat (IVS Chat WebSocket) ----------
  function chatSend(content, attrs) {
    if (!S.ws || S.ws.readyState !== 1) return false;
    var id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random();
    S.ws.send(JSON.stringify({ Action: 'SEND_MESSAGE', RequestId: id, Content: content, Attributes: attrs }));
    return true;
  }
  function sendMedia() {
    if (!S.joined) return;
    chatSend('state', { type: 'media', mic: S.micOn ? '1' : '0', cam: S.camOn ? '1' : '0', hand: S.hand ? '1' : '0' });
  }

  async function connectChat(token) {
    if (!S.chatWanted) return;
    try {
      if (!token) {
        var t = await api('/api/call_tokens.php', { call_id: CALL_ID, only: 'chat' });
        token = t.chat_token;
        S.wsUrl = t.chat_ws;
      }
      if (!token) { closeChat('Chat closed'); return; }
      var ws = new WebSocket(S.wsUrl, token);
      ws.onopen = function () { setChatInfo(''); sendMedia(); };
      ws.onmessage = function (ev) { try { onChatMsg(JSON.parse(ev.data)); } catch (e) {} };
      ws.onclose = function () { if (S.chatWanted) setTimeout(function () { connectChat(null); }, 2000); };
      S.ws = ws;
    } catch (e) {
      setTimeout(function () { connectChat(null); }, 3000);
    }
  }

  function closeChat(label) {
    S.chatWanted = false;
    if (S.ws) { try { S.ws.close(); } catch (e) {} }
    $('chatInput').disabled = true;
    $('chatForm').querySelector('button').disabled = true;
    setChatInfo(label || 'Chat closed');
  }
  function setChatInfo(t) { $('chatInfo').textContent = t || ''; }

  function onChatMsg(m) {
    if (m.Type !== 'MESSAGE') return;
    var a = m.Attributes || {};
    var type = a.type || 'text';
    var sender = m.Sender || {};
    var mine = sender.UserId === S.me.uid;
    var name = (sender.Attributes && sender.Attributes.displayName) || '';

    if (type === 'text') {
      addMsg({ mine: mine, name: name, body: m.Content, ts: m.SendTime ? Date.parse(m.SendTime) / 1000 : Date.now() / 1000 });
    } else if (type === 'reaction') {
      floatEmoji(m.Content);
    } else if (type === 'media' && !mine) {
      var wasUp = S.peer.hand;
      S.peer = { mic: a.mic !== '0', cam: a.cam !== '0', hand: a.hand === '1' };
      if (S.peer.hand && !wasUp) toast('✋ ' + S.other + ' raised their hand', 3500);
      if (S.remoteTileId) updateTile(S.remoteTileId);
    }
  }

  function addMsg(m) {
    var list = $('chatList');
    var row = document.createElement('div');
    row.className = 'msg ' + (m.mine ? 'mine' : 'theirs');
    var meta = document.createElement('div');
    meta.className = 'meta';
    var time = new Date(m.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    meta.textContent = (m.mine ? 'You' : m.name) + ' · ' + time;
    var bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = m.body;
    row.appendChild(meta); row.appendChild(bubble);
    list.appendChild(row);
    list.scrollTop = list.scrollHeight;
    if (!m.mine && !S.chatVisible) { S.unread++; updateCtl(); }
  }
  function addSystemMsg(text) {
    var d = document.createElement('div');
    d.className = 'sys';
    d.textContent = text;
    $('chatList').appendChild(d);
    $('chatList').scrollTop = $('chatList').scrollHeight;
  }

  async function loadHistory() {
    try {
      var r = await api('/api/chat_history.php', { call_id: CALL_ID });
      r.messages.forEach(function (m) {
        addMsg({ mine: m.sender_id === BOOT.me.id, name: m.name, body: m.body, ts: m.ts });
      });
      S.unread = 0;
    } catch (e) { /* history is a nice-to-have */ }
  }

  function setChatVisible(v) {
    S.chatVisible = v;
    $('chatPanel').hidden = !v;
    $('roomBody').classList.toggle('chat-open', v);
    if (v) {
      S.unread = 0;
      $('chatList').scrollTop = $('chatList').scrollHeight;
      $('chatInput').focus();
    }
    updateCtl();
  }

  function floatEmoji(emoji) {
    if (document.body.classList.contains('chat-only')) return;
    var el = document.createElement('div');
    el.className = 'float-emoji';
    el.textContent = emoji;
    el.style.left = (10 + Math.random() * 80) + '%';
    $('reactions').appendChild(el);
    setTimeout(function () { el.remove(); }, 3200);
  }

  // ---------- call status (driven by the heartbeat) ----------
  function startTimer() {
    if (S.timerInt) return;
    S.timerStart = Date.now();
    show('timer');
    S.timerInt = setInterval(function () { $('timer').textContent = fmtClock((Date.now() - S.timerStart) / 1000); }, 1000);
  }
  function stopTimer() { if (S.timerInt) { clearInterval(S.timerInt); S.timerInt = null; } }

  function leaveAll() {
    stopShare();
    if (S.stage) { try { S.stage.leave(); } catch (e) {} S.stage = null; }
    stopPreviewTracks();
    stopTimer();
    Object.keys(S.tiles).forEach(function (k) { S.tiles[k].el.remove(); delete S.tiles[k]; });
    layoutTiles();
    hide('waiting');
    hide('netBadge');
  }

  function handleStatus(st) {
    S.status = st;
    if (st === 'ringing' && S.joined) {
      showOverlay({
        title: 'Calling ' + S.other + '…', text: 'Waiting for them to answer.', avatar: S.other, pulse: true,
        actions: [{ label: 'Cancel call', cls: 'btn-danger', onClick: endCall }]
      });
    } else if (st === 'active') {
      hideOverlay();
      if (S.joined) startTimer();
      updateWaiting();
    }
  }

  function handleWatch(w) {
    if (!w || S.ended) return;
    if (w.status === 'ringing' || w.status === 'active') { handleStatus(w.status); return; }

    S.ended = true;
    S.status = w.status;
    leaveAll();
    hide('prejoin');

    if (w.status === 'ended' && w.chat_open) {
      enterChatOnly(w.chat_secs_left, S.joined);
      return;
    }
    var msg = { declined: S.other + ' declined the call.', missed: S.iCancelled ? 'You cancelled the call.' : S.other + ' did not answer.', ended: 'The call has ended.' }[w.status] || 'The call has ended.';
    show('callView'); hide('controls');
    showOverlay({ title: msg, text: '', avatar: S.other, actions: [{ label: 'Back to lobby', href: '/lobby.php' }] });
  }

  function enterChatOnly(secs, fromCall) {
    S.ended = true;
    hide('prejoin'); hide('callView'); hide('controls');
    document.body.classList.add('chat-only');
    $('callTitle').textContent = 'Chat with ' + S.other;
    hide('timer');
    show('backLink');
    setChatVisible(true);
    if (fromCall) {
      addSystemMsg('The call has ended. You can keep chatting for a little while.');
    } else {
      S.chatWanted = true;
      loadHistory().then(function () { connectChat(null); });
    }
    var left = secs == null ? 0 : secs;
    function paint() { setChatInfo('Closes in ' + fmtClock(left)); }
    paint();
    S.chatTimer = setInterval(function () {
      left--;
      if (left <= 0) {
        clearInterval(S.chatTimer);
        closeChat('Chat closed');
        addSystemMsg('This chat has expired.');
      } else { paint(); }
    }, 1000);
  }

  async function heartbeat() {
    try {
      var d = await api('/api/heartbeat.php', { watch_call: CALL_ID });
      handleWatch(d.watch);
    } catch (e) { /* transient */ }
  }

  // ---------- boot ----------
  $('chatForm').onsubmit = function (ev) {
    ev.preventDefault();
    var body = $('chatInput').value.trim();
    if (!body) return;
    if (!chatSend(body, { type: 'text' })) { toast('Chat is reconnecting. Try again in a moment.'); return; }
    $('chatInput').value = '';
    api('/api/chat_save.php', { call_id: CALL_ID, body: body }).catch(function () {});
  };

  wireControls();
  updateCtl();

  if (S.status === 'ringing' || S.status === 'active') {
    if (S.status === 'ringing' && S.role === 'callee') {
      location.href = '/lobby.php';      // the callee must accept the call first
    } else {
      initPrejoin();
    }
  } else if (S.status === 'ended' && BOOT.chat_open) {
    enterChatOnly(BOOT.chat_secs_left, false);
  } else {
    S.ended = true;
    show('callView'); hide('controls');
    showOverlay({ title: 'This call has finished.', avatar: S.other, actions: [{ label: 'Back to lobby', href: '/lobby.php' }] });
  }

  setInterval(heartbeat, 3000);
  heartbeat();
})();
IVSPOC_EOF
```

## C.6 Stylesheet

**`/var/www/ivs-poc/public/assets/css/app.css`**

```bash
cat > /var/www/ivs-poc/public/assets/css/app.css <<'IVSPOC_EOF'
/* IVS Meet: black, gold, violet and red. Dark by default, light optional. */
:root, [data-theme="dark"] {
  --bg: #0b0b10;
  --surface: #14141c;
  --surface-2: #1d1d28;
  --border: #2b2b3b;
  --text: #f4f1e8;
  --muted: #9b99ab;
  --gold: #d4af37;
  --gold-2: #f2d97c;
  --gold-ink: #1a1405;
  --violet: #7c4dff;
  --violet-2: #a186ff;
  --red: #e53935;
  --green: #2ecc71;
  --shadow: 0 10px 40px rgba(0, 0, 0, .55);
}
[data-theme="light"] {
  --bg: #f6f3ea;
  --surface: #ffffff;
  --surface-2: #efebdf;
  --border: #ddd6c2;
  --text: #17151f;
  --muted: #6c697a;
  --gold: #b8921c;
  --gold-2: #d9b650;
  --gold-ink: #1a1405;
  --violet: #6a3df0;
  --violet-2: #8c6cf6;
  --red: #d32f2f;
  --green: #1fa85a;
  --shadow: 0 10px 30px rgba(40, 30, 10, .15);
}

* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { height: 100%; }
body {
  margin: 0;
  background: radial-gradient(1200px 600px at 80% -10%, rgba(124, 77, 255, .14), transparent 60%),
              radial-gradient(900px 500px at -10% 110%, rgba(212, 175, 55, .10), transparent 60%),
              var(--bg);
  color: var(--text);
  font-family: "Inter", "Segoe UI", system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif;
  font-size: 15px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
h2, h3 { margin: 0 0 6px; letter-spacing: .2px; }
a { color: var(--gold); }
.muted { color: var(--muted); }
.small { font-size: 12.5px; }
.center { text-align: center; }
.inline { display: inline; margin: 0; }
.row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 12px; }
.center-row { justify-content: center; }

/* ---------- buttons ---------- */
.btn {
  appearance: none; border: 1px solid transparent; cursor: pointer; text-decoration: none;
  padding: 10px 18px; border-radius: 10px; font: inherit; font-weight: 600; letter-spacing: .2px;
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  transition: transform .08s ease, filter .15s ease, background .15s ease;
}
.btn:hover { filter: brightness(1.08); }
.btn:active { transform: translateY(1px); }
.btn:disabled { opacity: .45; cursor: not-allowed; filter: none; }
.btn-block { width: 100%; }
.btn-gold { background: linear-gradient(135deg, var(--gold-2), var(--gold)); color: var(--gold-ink); }
.btn-violet { background: linear-gradient(135deg, var(--violet-2), var(--violet)); color: #fff; }
.btn-danger { background: var(--red); color: #fff; }
.btn-ghost { background: transparent; color: var(--text); border-color: var(--border); }
.btn-ghost:hover { background: var(--surface-2); }
.icon-btn {
  appearance: none; border: 1px solid var(--border); background: var(--surface); color: var(--text);
  width: 36px; height: 36px; border-radius: 10px; cursor: pointer; font-size: 16px;
}
.icon-btn:hover { background: var(--surface-2); }

/* ---------- layout pieces ---------- */
.topbar {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 12px 20px; background: color-mix(in srgb, var(--surface) 88%, transparent);
  border-bottom: 1px solid var(--border); backdrop-filter: blur(8px);
}
.topbar-right { display: flex; align-items: center; gap: 10px; }
.brand { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 18px; letter-spacing: .4px; }
.brand b { color: var(--gold); }
.brand-mark {
  width: 22px; height: 22px; border-radius: 7px;
  background: linear-gradient(135deg, var(--gold-2), var(--gold) 55%, var(--violet));
  box-shadow: 0 0 18px rgba(212, 175, 55, .45);
}
.brand-lg { justify-content: center; font-size: 26px; margin-bottom: 4px; }
.brand-lg .brand-mark { width: 30px; height: 30px; border-radius: 9px; }
.user-chip { display: inline-flex; align-items: center; gap: 8px; color: var(--muted); }
.container { max-width: 760px; margin: 28px auto; padding: 0 16px; display: grid; gap: 18px; }
.card {
  background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 22px;
  box-shadow: var(--shadow);
}
.card h2 { font-size: 18px; }
.alert {
  background: color-mix(in srgb, var(--red) 16%, transparent); border: 1px solid var(--red);
  color: var(--text); padding: 10px 12px; border-radius: 10px; margin: 12px 0;
}
.banner {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  background: linear-gradient(135deg, color-mix(in srgb, var(--violet) 28%, var(--surface)), var(--surface));
  border: 1px solid var(--violet); border-radius: 14px; padding: 14px 18px; font-weight: 600;
}

/* ---------- forms ---------- */
.field { display: grid; gap: 6px; margin: 14px 0; }
.field > span { font-size: 12.5px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: .6px; }
input, select {
  width: 100%; padding: 11px 12px; border-radius: 10px; border: 1px solid var(--border);
  background: var(--surface-2); color: var(--text); font: inherit; outline: none;
}
input:focus, select:focus { border-color: var(--gold); box-shadow: 0 0 0 3px color-mix(in srgb, var(--gold) 25%, transparent); }

/* ---------- login ---------- */
.auth-page { display: grid; place-items: center; min-height: 100vh; padding: 16px; }
.auth-card {
  width: 100%; max-width: 400px; background: var(--surface); border: 1px solid var(--border);
  border-radius: 20px; padding: 32px 28px; box-shadow: var(--shadow);
}
.theme-toggle { position: fixed; top: 16px; right: 16px; }

/* ---------- avatar and presence ---------- */
.avatar {
  position: relative; width: 44px; height: 44px; border-radius: 50%; flex: none;
  display: inline-flex; align-items: center; justify-content: center; font-weight: 700;
  background: linear-gradient(135deg, var(--violet), #3b2a8f); color: #fff;
}
.avatar.sm { width: 28px; height: 28px; font-size: 13px; }
.avatar.xl { width: 96px; height: 96px; font-size: 34px; }
.dot { position: absolute; right: -1px; bottom: -1px; width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--surface); }
.dot.on { background: var(--green); }
.dot.off { background: #6b6b7b; }
.pulse { animation: pulse 1.6s ease-in-out infinite; }
@keyframes pulse {
  0% { box-shadow: 0 0 0 0 rgba(212, 175, 55, .55); }
  70% { box-shadow: 0 0 0 22px rgba(212, 175, 55, 0); }
  100% { box-shadow: 0 0 0 0 rgba(212, 175, 55, 0); }
}

/* ---------- contacts ---------- */
.contacts { list-style: none; margin: 14px 0 0; padding: 0; display: grid; gap: 10px; }
.contact {
  display: flex; align-items: center; gap: 14px; padding: 12px 14px;
  border: 1px solid var(--border); border-radius: 14px; background: var(--surface-2);
}
.contact-main { flex: 1; display: grid; }
.contact-main small { color: var(--muted); }

/* ---------- modal ---------- */
.modal {
  position: fixed; inset: 0; z-index: 50; display: grid; place-items: center;
  background: rgba(5, 5, 10, .72); backdrop-filter: blur(6px);
}
.modal-card {
  width: min(92vw, 360px); text-align: center; background: var(--surface); border: 1px solid var(--gold);
  border-radius: 20px; padding: 30px 24px; box-shadow: var(--shadow);
}
.modal-card .avatar { margin: 0 auto 14px; }

/* ---------- toasts ---------- */
#toasts { position: fixed; top: 70px; right: 16px; z-index: 100; display: grid; gap: 8px; }
.toast {
  background: var(--surface); border: 1px solid var(--gold); color: var(--text);
  padding: 10px 14px; border-radius: 10px; box-shadow: var(--shadow); max-width: 320px;
  animation: slidein .25s ease; transition: opacity .3s;
}
.toast.out { opacity: 0; }
@keyframes slidein { from { transform: translateY(-8px); opacity: 0; } to { transform: none; opacity: 1; } }

/* ---------- call room ---------- */
.room-page { display: flex; flex-direction: column; height: 100vh; height: 100dvh; overflow: hidden; }
.call-title { display: flex; align-items: center; gap: 12px; font-weight: 600; }
.timer { background: var(--surface-2); border: 1px solid var(--border); border-radius: 999px; padding: 2px 10px; font-variant-numeric: tabular-nums; color: var(--gold); }
.net-badge { font-size: 12.5px; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--border); }
.net-badge.warn { color: var(--gold); border-color: var(--gold); }
.net-badge.bad { color: #fff; background: var(--red); border-color: var(--red); }

.room-body { flex: 1; min-height: 0; display: grid; grid-template-columns: 1fr; }
.room-body.chat-open { grid-template-columns: minmax(0, 1fr) 340px; }

.prejoin { grid-column: 1 / -1; overflow: auto; display: grid; place-items: center; padding: 20px; }
.prejoin-card { width: min(980px, 100%); }
.pre-grid { display: grid; grid-template-columns: 1.2fr 1fr; gap: 24px; margin-top: 12px; }
.pre-video { position: relative; aspect-ratio: 16 / 9; background: #000; border-radius: 14px; overflow: hidden; border: 1px solid var(--border); }
.pre-video video { width: 100%; height: 100%; object-fit: cover; transform: scaleX(-1); }
.pre-nocam { position: absolute; inset: 0; display: grid; place-items: center; color: var(--muted); }
.meter { height: 10px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--border); overflow: hidden; }
#meterBar { height: 100%; width: 0; background: linear-gradient(90deg, var(--green), var(--gold), var(--red)); transition: width .06s linear; }

.call-view { position: relative; min-height: 0; display: flex; }
.tiles {
  flex: 1; min-height: 0; padding: 14px; display: grid; gap: 14px;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); grid-auto-rows: minmax(0, 1fr);
}
.tile {
  position: relative; border-radius: 18px; overflow: hidden; background: var(--surface-2);
  border: 1px solid var(--border); min-height: 0; box-shadow: var(--shadow);
}
.tile video { width: 100%; height: 100%; object-fit: cover; background: #000; }
.tile.screen { grid-column: 1 / -1; order: -1; border-color: var(--violet); }
.tile.screen video { object-fit: contain; }
.tile .mirror { transform: scaleX(-1); }
.tile .avatar { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); display: none; }
.tile.novideo .avatar { display: inline-flex; }
.tile.novideo video { visibility: hidden; }
.tile.self { border-color: color-mix(in srgb, var(--gold) 55%, var(--border)); }
.tlabel {
  position: absolute; left: 12px; bottom: 12px; display: flex; gap: 8px; align-items: center;
  background: rgba(0, 0, 0, .55); color: #fff; padding: 4px 10px; border-radius: 999px; font-size: 13px;
}
.tiles[data-n="1"] { grid-template-columns: minmax(0, 1fr); }

.waiting {
  position: absolute; left: 50%; top: 14px; transform: translateX(-50%);
  background: var(--surface); border: 1px solid var(--gold); color: var(--gold);
  padding: 6px 16px; border-radius: 999px; z-index: 3;
}
.share-banner {
  position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 3;
  background: var(--violet); color: #fff; padding: 6px 16px; border-radius: 999px; font-weight: 600;
}
.overlay { position: absolute; inset: 0; z-index: 5; display: grid; place-items: center; background: rgba(5, 5, 10, .78); backdrop-filter: blur(6px); }
.overlay-card { text-align: center; padding: 24px; }
.overlay-card .avatar { margin: 0 auto 16px; }

.reactions { position: absolute; inset: 0; pointer-events: none; overflow: hidden; z-index: 4; }
.float-emoji { position: absolute; bottom: 70px; font-size: 44px; animation: floatup 3s ease-out forwards; }
@keyframes floatup { 0% { transform: translateY(0) scale(.6); opacity: 0; } 15% { opacity: 1; transform: translateY(-30px) scale(1.1); } 100% { transform: translateY(-380px) scale(1); opacity: 0; } }

/* ---------- controls ---------- */
.controls {
  display: flex; justify-content: center; align-items: center; gap: 14px; padding: 12px;
  background: var(--surface); border-top: 1px solid var(--border);
}
.ctl-wrap { position: relative; }
.ctl {
  position: relative; width: 52px; height: 52px; border-radius: 50%; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; font-size: 22px;
  background: var(--surface-2); color: var(--text); border: 1px solid var(--border);
  transition: transform .08s ease, background .15s ease;
}
.ctl:hover { background: color-mix(in srgb, var(--gold) 18%, var(--surface-2)); }
.ctl:active { transform: scale(.95); }
.ctl:disabled { opacity: .4; cursor: not-allowed; }
.ctl.off { background: color-mix(in srgb, var(--red) 28%, var(--surface-2)); border-color: var(--red); color: #ffb4b0; }
.ctl.on { background: var(--violet); border-color: var(--violet); color: #fff; }
.ctl-end { background: var(--red); border-color: var(--red); color: #fff; width: 64px; border-radius: 26px; }
.ctl-end:hover { background: #ff4a46; }
.badge {
  position: absolute; top: -4px; right: -4px; min-width: 20px; height: 20px; padding: 0 5px;
  border-radius: 999px; background: var(--red); color: #fff; font-size: 12px; font-weight: 700;
  display: inline-flex; align-items: center; justify-content: center;
}
.emoji-pop {
  position: absolute; bottom: 64px; left: 50%; transform: translateX(-50%); display: flex; gap: 4px;
  background: var(--surface); border: 1px solid var(--gold); padding: 8px; border-radius: 999px; box-shadow: var(--shadow);
}
.emoji-pop button { appearance: none; border: 0; background: transparent; font-size: 26px; cursor: pointer; padding: 4px 6px; border-radius: 10px; }
.emoji-pop button:hover { background: var(--surface-2); }

/* ---------- chat ---------- */
.chat { display: flex; flex-direction: column; min-height: 0; background: var(--surface); border-left: 1px solid var(--border); }
.chat-head { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-bottom: 1px solid var(--border); }
.chat-head .muted { flex: 1; }
.chat-list { flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.msg { max-width: 86%; display: grid; gap: 3px; }
.msg.mine { align-self: flex-end; }
.msg .meta { font-size: 11.5px; color: var(--muted); }
.msg.mine .meta { text-align: right; }
.bubble { padding: 9px 13px; border-radius: 14px; background: var(--surface-2); border: 1px solid var(--border); word-wrap: break-word; overflow-wrap: anywhere; }
.msg.mine .bubble { background: linear-gradient(135deg, var(--gold-2), var(--gold)); color: var(--gold-ink); border-color: transparent; }
.sys { align-self: center; font-size: 12.5px; color: var(--muted); background: var(--surface-2); padding: 4px 12px; border-radius: 999px; }
.chat-form { display: flex; gap: 8px; padding: 12px; border-top: 1px solid var(--border); }

body.chat-only .room-body { grid-template-columns: 1fr; }
body.chat-only .chat { width: min(720px, 100%); margin: 14px auto; border: 1px solid var(--border); border-radius: 16px; overflow: hidden; }
body.chat-only #chatClose { display: none; }

@media (max-width: 860px) {
  .pre-grid { grid-template-columns: 1fr; }
  .room-body.chat-open { grid-template-columns: 1fr; }
  .room-body.chat-open .chat { position: fixed; inset: 58px 0 78px 0; z-index: 20; }
  body.chat-only .chat { position: static; }
  .tiles { grid-template-columns: 1fr; }
  .controls { gap: 8px; }
  .ctl { width: 46px; height: 46px; }
  .ctl-end { width: 56px; }
}
IVSPOC_EOF
```


# Appendix D: HTTP-only mode (no certificate at all), not recommended and not tested

Use this only if you really do not want any certificate. Browsers block camera, microphone and screen capture on plain `http://` pages, so **every tester must change a setting in their own browser**. Also, passwords and call data travel unencrypted over the internet. Safari has no way to do this.

**1. Turn off the secure cookie flag (Server):**

```bash
sed -i "s/'cookie_secure'      => true,/'cookie_secure'      => false,/" /var/www/ivs-poc/config.php
grep -n cookie_secure /var/www/ivs-poc/config.php
```

**2. Serve the app on port 80 instead of redirecting to HTTPS (Server):**

```bash
cat > /etc/httpd/conf.d/ivs-poc.conf <<'EOF'
ServerTokens Prod
ServerSignature Off

<VirtualHost *:80>
    DocumentRoot /var/www/ivs-poc/public

    <Directory /var/www/ivs-poc/public>
        Options -Indexes +FollowSymLinks
        AllowOverride None
        Require all granted
        DirectoryIndex index.php
    </Directory>

    <FilesMatch "\.php$">
        SetHandler "proxy:unix:/run/php-fpm/www.sock|fcgi://localhost"
    </FilesMatch>

    Header always set X-Content-Type-Options "nosniff"
    Header always set X-Frame-Options "DENY"
    Header always set Referrer-Policy "same-origin"

    ErrorLog  /var/log/httpd/ivs-poc-error.log
    CustomLog /var/log/httpd/ivs-poc-access.log combined
</VirtualHost>
EOF
httpd -t && systemctl restart httpd
```

**3. On every tester's browser, tell it to treat the address as secure:**

- **Chrome:** open `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, enter `http://<ELASTIC_IP>`, set the flag to **Enabled**, click **Relaunch**.
- **Edge:** same, at `edge://flags/#unsafely-treat-insecure-origin-as-secure`.
- **Firefox:** open `about:config` and set `media.devices.insecure.enabled` and `media.getusermedia.insecure.enabled` to `true`.

Then open **http://<ELASTIC_IP>/**. To go back to HTTPS, set `cookie_secure` to `true`, restore the Part 2.4 Apache file, and run `systemctl restart httpd`.
