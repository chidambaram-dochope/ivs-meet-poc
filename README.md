# IVS Meet: 1:1 video calling and chat on Amazon IVS (POC)

An internal proof of concept that checks whether **Amazon IVS** can power a one-to-one video/voice call with chat, using an ordinary **LAMP** stack (Apache + PHP 8.2 + MariaDB) on a single EC2 instance.

> POC only. Two hard-coded users, one server, self-signed HTTPS, open security group. Not production-ready.

![Live call](docs/images/17-live-call.jpeg)

## What it does
- Login, contact list with online status, ring / accept / decline
- Device check (camera, microphone, speaker test tone)
- Mute, camera on/off, screen share, emoji reactions, raise hand, chat
- Chat stays for 30 minutes after the call, then is deleted by a cron job
- Dark and light theme (gold, black, violet, red)

## How it works
IVS carries the video, audio and live chat. PHP decides who may join, issues the access tokens and tracks the call.

![Architecture](docs/images/00-architecture.png)
![Request flow](docs/images/18-request-flow.png)
![Sequence](docs/images/19-sequence-diagram.png)

| Area | Technology |
|---|---|
| Video and audio | IVS Real-Time Streaming (Stage), IVS Web Broadcast SDK 1.36.0 (WebRTC) |
| Chat | IVS Chat (WebSocket); a copy is saved in MariaDB for the 30-minute history |
| Server | Apache + PHP-FPM, AWS SDK for PHP, MariaDB |
| AWS access | EC2 **instance role** (no access keys stored anywhere) |
| Region | ap-south-1 (Mumbai) |

## Repository layout
| Path | Purpose |
|---|---|
| `config.php` | DB login, region, timings. **Set the DB password on the server, never commit it** |
| `lib/bootstrap.php` | Session, DB, CSRF, JSON helpers |
| `lib/calls.php` | Call helpers (missed calls, chat window, end call) |
| `lib/aws.php` | The only file that calls AWS: Stage, chat room and token creation |
| `sql/schema.sql` | Tables `users`, `calls`, `messages` |
| `cli/seed.php` | Creates or resets the two users (`SEED_PASSWORD` env var optional) |
| `cli/test_aws.php` | Smoke test against IVS Real-Time and IVS Chat |
| `cron/cleanup.php` | Expires calls, deletes Stages, chat rooms and messages |
| `public/` | The only folder Apache serves: pages, `api/` endpoints, JS, CSS |
| `docs/BUILD-MANUAL.md` | Full step-by-step build manual |

## IAM role for the EC2 instance
Trust `ec2.amazonaws.com`, inline policy on `*`:
`ivs:CreateStage`, `ivs:DeleteStage`, `ivs:GetStage`, `ivs:ListStages`, `ivs:CreateParticipantToken`, `ivschat:CreateRoom`, `ivschat:DeleteRoom`, `ivschat:GetRoom`, `ivschat:CreateChatToken`.

## Quick start (on the EC2 server)
Follow `docs/BUILD-MANUAL.md` for the full procedure. In short:
1. Install `httpd mod_ssl php8.2 php8.2-fpm php8.2-mysqlnd php8.2-mbstring php8.2-xml mariadb105-server`.
2. Create the database `ivspoc` and a user, load `sql/schema.sql`.
3. Create a self-signed certificate (browsers block camera and microphone on plain HTTP).
4. Put the code in `/var/www/ivs-poc`, run `composer install`, set the DB password in `config.php`.
5. `sudo -u apache php cli/seed.php`, then `sudo -u apache php cli/test_aws.php`.
6. Start `php-fpm` and `httpd`, and add `cron/cleanup.php` to cron (every 5 minutes).

## Notes
- Change the default `test123` password (`SEED_PASSWORD=... php cli/seed.php`) if the server is reachable from the internet.
- Delete the Stage and chat rooms when you finish testing so nothing is left running.
- The code was syntax-checked and exercised in a live two-user call (video, audio, chat). Screen share, emoji reactions and raise hand are implemented but were not part of that verification.
