# Running EchoStake on your own server

This kit puts the whole site on one rented Linux server (a VPS): the website, the API, Bet Bot, and the
odds readers for Kenyan bookmakers. It runs 24/7, restarts itself after a crash or reboot, has HTTPS,
backs up the database, and updates with one command.

```
 Internet ──HTTPS──▶ Caddy (certificates, renewal) ──▶ EchoStake site + API + Bet Bot (port 4000, local only)
                                                         ▲
                       odds readers (Betika, SportPesa, SportyBet) ─┘      database: /var/lib/echostake
```

## 1. Rent a server

- **Ubuntu 24.04**, 2 CPU cores, 4 GB RAM, 80 GB SSD to start (it can be resized later).
- **In Kenya if you can.** Betika, SportPesa and some others only answer computers in Kenya, so a
  Kenyan server can read their odds itself. Search "VPS Kenya" and check the host offers Ubuntu 24.04
  and full root (SSH) access. A server abroad works too, but then those readers must run on a computer
  in Kenya (see [docs/bet-bot.md](../docs/bet-bot.md)).
- Log in with an **SSH key**, not a password, if the host offers it.

## 2. Point your domain at it

Buy the domain (e.g. a `.co.ke` from a KENIC registrar). In its DNS settings add two **A records** with
the server's IP address: one for `@` (the domain itself) and one for `www`. It can take up to a few hours
to work everywhere. HTTPS starts by itself once it does.

## 3. Get the code onto the server

The repository is private, so the server gets its own **read-only deploy key**. Connect to the server
(`ssh root@<server IP>`) and run:

```bash
sudo mkdir -p /var/lib/echostake/.ssh && sudo ssh-keygen -t ed25519 -N "" -C echostake-server -f /var/lib/echostake/.ssh/id_ed25519 && sudo cat /var/lib/echostake/.ssh/id_ed25519.pub
```

Copy the line it prints. On GitHub: the repository → Settings → Deploy keys → Add deploy key → paste it,
leave "Allow write access" **off**. Then:

```bash
sudo GIT_SSH_COMMAND="ssh -i /var/lib/echostake/.ssh/id_ed25519 -o StrictHostKeyChecking=accept-new" git clone -b claude/multibook-bot git@github.com:steve00x/echostakebet.git /opt/echostake
```

(Once this work is merged into the main branch, use `-b master` instead, or switch later with
`sudo -u echostake git -C /opt/echostake checkout master`.)

## 4. Run the setup (one command)

```bash
sudo bash /opt/echostake/deploy/setup.sh your-domain.co.ke
```

It takes about 5 minutes and installs Node.js 24, Caddy (HTTPS), a firewall (only SSH, HTTP and HTTPS
open), automatic security updates and fail2ban (blocks password guessing). It creates a user just for the
site, builds it, writes the settings file with new random secrets, and starts everything. Running it again
is safe: your settings and data are kept.

## 5. Your settings and keys

Keys go only in the settings file **on the server**, never in chat, email or the repository:

```bash
sudo nano /opt/echostake/apps/api/.env
```

Fill in `ADMIN_PHONES`, company details, and the Bet Bot keys you use (`THE_ODDS_API_KEY`,
`ODDSPAPI_API_KEY`, `TELEGRAM_BOT_TOKEN`). Save (Ctrl+O, Enter, Ctrl+X), then run `sudo echostake restart`.
Everything else you can set is listed in `apps/api/.env.example`.

**Before you open the site to the public:** set up SMS (`SMS_PROVIDER=africastalking` with your Africa's
Talking keys). Until then, sign-up codes are shown on screen, so anyone can register any number. Payments
are step 8.

## 6. Your admin account

Open `https://your-domain.co.ke`, register with your phone number, then on the server:

```bash
sudo echostake make-admin 07XXXXXXXX
```

Log in again and turn on two-step login (authenticator app) in your profile: the admin area requires it.

## 7. Turn on the odds readers

On the site, as admin: **Bet Bot → Settings → Agents** → add one named "server readers" and copy the
token. Then on the server:

```bash
sudo echostake readers
```

It asks for the token (it won't show on screen) and which bookmakers to read (Betika, SportPesa and
SportyBet by default). Because you're an admin, their prices are shared with every user. Check after a
minute with `echostake agent-logs`: you should see lines like `sportybet: 491 matches in 7 pages`.
If a bookmaker answers "blocked", the server isn't seen as being in Kenya: remove it from the list
(run `sudo echostake readers` again) and read it from a computer in Kenya instead.

The server only reads public odds. It never logs into anyone's bookmaker account: users' bets are still
placed by their own agent on their own computer.

## 8. Payments (M-Pesa to your business number)

The site uses its existing payment method: players send money to your business phone number, Till or
Paybill, and the phone that receives it forwards the M-PESA SMS to the site, which credits the player's
wallet. Players buy Bet Bot tokens from that wallet. No Daraja keys needed. On this server the M-Pesa
simulator is always off, so nobody can make money for free.

1. **Admin → Settings → M-PESA:** enter your number type (phone, Till or Paybill), the number, and the
   name M-PESA shows, and turn on **Read deposits from SMS**. (The "Use Daraja" switch has no effect until
   you add Daraja keys.)
2. **On the business phone,** install an SMS-forwarding app that can post to a web address, give it SMS
   permission only, and add one rule: sender `MPESA` only, to the address from

   ```bash
   sudo echostake sms-url
   ```

   as JSON `{"from": "%sender%", "text": "%text%"}` (use the app's own names for sender and message).
3. **Test:** send KES 10 from another registered number. It should appear in the player's wallet within
   seconds, and under **Admin → Payments → SMS deposits**. Payments from numbers that don't match a player
   wait there for you to assign; you can also paste an M-PESA message the phone missed.
4. **Withdrawals** wait in **Admin → Payout queue**: send each from the business phone, then enter the
   M-PESA code. Set the hours you send them in Settings (players see them).

Keep the business phone charged, online and unlocked by the SMS app's rules: if it's off, deposits wait
until it's back (or until you paste the messages in).

## 9. Backups

- The site backs up its database by itself to `/var/lib/echostake/backups` (the last 14 kept), and
  `echostake update` makes one before every update.
- **Also copy them off the server**, so losing the server doesn't lose users' balances and bets. With
  rclone (installed), connect a Google Drive, Backblaze B2, Dropbox or other storage:

  ```bash
  sudo mkdir -p /etc/echostake && sudo rclone config --config /etc/echostake/rclone.conf
  ```

  Name the connection e.g. `offsite`, then:

  ```bash
  echo 'OFFSITE_REMOTE=offsite:echostake-backups' | sudo tee /etc/echostake/offsite.env && sudo chmod 600 /etc/echostake/* && sudo systemctl enable --now echostake-offsite.timer
  ```

  Backups are then copied every 6 hours. `echostake status` shows the timer.
- To put a backup back: `sudo echostake restore /var/lib/echostake/backups/<file>.db`. It asks first, and
  keeps the current database aside.

## Everyday commands

| Command | What it does |
|---|---|
| `echostake status` | Is everything running? Last backup, disk, memory, code version |
| `sudo echostake update` | Backs up, gets the latest code, rebuilds, restarts. If the new version doesn't start, it goes back to the previous one by itself |
| `echostake logs` / `echostake logs -f` | The site's log (`-f` follows it live) |
| `echostake agent-logs` | The odds readers' log |
| `sudo echostake restart` | Restart after changing the settings file |
| `sudo echostake backup` | Back up the database now |
| `sudo echostake restore <file>` | Put a backup back |
| `sudo echostake make-admin <phone>` | Make a number an admin (`--role=director` etc.) |
| `sudo echostake readers` | Set or change the odds readers |
| `sudo echostake sms-url` | The address the business phone forwards M-PESA SMS to |

## Security, in short

- Only ports 22 (SSH), 80 and 443 are open; the site itself listens only inside the server.
- The site runs as its own user, can write only to `/var/lib/echostake`, and is locked down by systemd
  (`systemd-analyze security echostake` rates it 3.1, "OK").
- Settings files are readable only by that user. Security updates install by themselves.
- Once you can log in with your SSH key, turn off password logins: set `PasswordAuthentication no` in
  `/etc/ssh/sshd_config`, then `sudo systemctl restart ssh` (keep your current session open until you've
  checked a new login works).

## What was tested

The kit was run end to end on a fresh Ubuntu 24.04 machine with systemd: setup (twice), HTTPS through
Caddy (with a test certificate), restart after a crash, clean stops, a good update, a broken update going
back by itself, the off-server copy, restore, `make-admin`, the odds readers sharing SportyBet's prices, and (in the test suite) a live server
refusing the simulator while an M-PESA SMS credits a player who then buys tokens.
Not tested there: downloading Node.js from NodeSource and Caddy from its own repository (that test machine
couldn't reach them; a normal server can), and a real certificate (needs a real domain).
