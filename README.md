# Bucket List, Stage 1

A private, invite-only travel bucket list for friends.

Stage 1 includes: first-time setup, single-use invite links (7 days, 15 per person), 90-day sign-in with no password,
My list (add, edit, delete, filter), a destination page, People (invite, remove), and Settings (name, sign out, delete account).
Not yet: My circle, groups, comments, photos, recommendations, Get ideas, travel partner. Those come in later stages.

## Put it on Render (free tier, for testing with sample data)

1. On github.com create a new **private** repository named `bucket-list`.
   Choose "uploading an existing file", and drag in everything from the unzipped folder
   (the files and the three folders `lib`, `public`, `test`). Then Commit.
2. On render.com choose New, then Blueprint, pick the `bucket-list` repository, leave the path as `render.yaml`, and Apply.
3. When Render asks for `SETUP_CODE`, make up a private code (for example `river-4417-sun`) and save it somewhere safe.
   `SESSION_SECRET` and the database are filled in for you.
4. Wait for "Live". Open the address Render shows (it ends in .onrender.com) and enter your first name and the setup code.
5. Open People, tap Make an invite link, and text the link to one friend.

## Good to know
- Free tier: the app sleeps after 15 minutes and wakes in about a minute; the free database expires after 30 days. Use sample data only.
- Photos arrive in a later stage, together with the paid setup (persistent storage).
- Setup works only while no account exists, and only with the setup code.
- To get a friend back in after they lose their phone, use Sign-in link next to their name on Invite a friend (a new invite would start an empty list). To add a second device yourself, use Profile and settings → Add another device.
- Optional later: set `PUBLIC_URL` (for example https://MyBucketList.RickWetzel.online) so invite links use your own address.

## Run it on your own computer
    npm install
    npm test                      # 23 tests, includes tries to read other people's lists
    DATABASE_URL=postgres://... SETUP_CODE=abc npm start


## Stage 2 (My circle)

New: My circle feed, groups, comments, "I've been here", "Add to my list", and owner recovery at `/recover` (uses the SETUP_CODE setting).
The database tables are added automatically the first time the new version starts. No settings change.
Your circle = people you invited, the person who invited you, and people in your groups. Friends of friends are never shown.

## Stage 3 (photos and suggestions)

Photos are stored in the folder named by the `UPLOAD_DIR` setting. If it is not set, photos stay switched off, so nothing is lost on the free plan.
To turn photos on in Render: upgrade the web service to a paid plan, add a Disk (mount path `/var/data`), and add the setting `UPLOAD_DIR` = `/var/data/uploads`.
Pictures are shrunk on the phone before upload (longest side 1600 pixels), which also removes where they were taken. Limit: 10 per destination.
"Suggest to a friend" sends only the name, place and trip type. The other person decides whether to add it.

## Stage 4: Get ideas with Claude

Turn it on by adding one setting in Render (Environment): `ANTHROPIC_API_KEY` (create the key in the Anthropic Console; never put it in code or GitHub).
Optional settings:

| Setting | Default | Meaning |
|---|---|---|
| `IDEAS_PER_PERSON_PER_DAY` | 3 | Idea requests each person gets per day |
| `IDEAS_DAILY_CAP` | 10 | Idea requests for the whole group per day |
| `IDEAS_MODEL` | claude-sonnet-5-5 | Model used (try `claude-haiku-5-5` to compare) |
| `IDEAS_TIMEZONE` | America/New_York | Decides when "a day" resets (midnight) |
| `IDEAS_PRICE_IN` / `IDEAS_PRICE_OUT` | 3 / 15 | Dollars per million tokens, used only for the cost estimate |

One tap of Get ideas (or Show me different ideas) = one request = one Claude call returning about five places. Failed or empty requests do not count.
Claude is sent only the requester's own list (names, countries, status, stars, trip length, cost, trip type) and what they typed. Never notes, photos, or other people's lists.
The owner sees usage and estimated cost under Settings, Ideas usage.


## Weekly email

Each person can turn on a weekly note in Profile and settings (they enter their own email). It lists new destinations on friends' lists and friends' comments, ratings and photos on their own list. Nothing is sent in a quiet week.

Setup, once:
1. Make a free account at resend.com, add the domain rickwetzel.online, and add the DNS records it shows at GoDaddy. Wait until Resend says the domain is verified.
2. In Resend, create an API key.
3. In Render, add environment variables: RESEND_API_KEY (the key), MAIL_FROM (for example `My Bucket List <weekly@rickwetzel.online>`), and CRON_SECRET (a long random value, at least 16 characters).
4. In GitHub, Settings > Secrets and variables > Actions, add APP_URL (the app's address) and CRON_SECRET (the same value as in Render).
5. To test, open the Actions tab, pick "Weekly email" and click "Run workflow". It runs on its own every Sunday at about 9 a.m. Eastern.

GitHub pauses scheduled workflows in a repository with no activity for 60 days; it emails you, and one click turns it back on.


## Photos for Tell me more

With PIXABAY_API_KEY set in Render, guide photos come from Pixabay (free key from pixabay.com/api/docs), downloaded into the app's database as Pixabay requires, captioned and credited. With PEXELS_API_KEY instead, they come from Pexels (free key from pexels.com/api), searched by the guide's highlights, with a caption and photographer credit. Without it, the app falls back to Wikimedia Commons. Guides saved with Wikimedia photos switch to Pexels the next time they're opened.
