# Sauce Server Status

A Discord bot that watches [shredsauce.com](https://shredsauce.com/) and the
[beta](https://shredsauce.com/beta/), each on its own, and posts when either
goes down and when it comes back. `/status` checks on demand.

## How it decides

- Checks once a minute. If a check disagrees with the current status it
  rechecks every 15 seconds: **3 failures in a row** mean down, **2 successes
  in a row** mean back up. One slow request never raises an alarm.
- A failure only counts if the bot can prove its **own** connection works
  (it asks Google, Cloudflare and Discord). If none answer, the problem is on
  the bot's side (power cut, router, ISP) and Shredsauce is not judged.
- The last status told to Discord is kept in `state.json`. After a restart or
  a power cut the bot does one quiet check and posts only if the status is
  really different from what it last said.
- An outage that could not be posted (Discord unreachable) and ended before it
  could be is dropped: no "back up" for a "down" nobody saw.

## Setup

Needs Node 20.12 or newer.

```bash
npm install
echo "TOKEN=your-bot-token" > .env
npm start
```

Optional settings in `.env`:

| Name | Default |
| --- | --- |
| `CHECK_URLS` | `Shredsauce=https://shredsauce.com/,Shredsauce beta=https://shredsauce.com/beta/` |
| `CHANNEL_IDS` | the three alert channels, comma separated |
| `CHECK_INTERVAL_SEC` | `60` |

The `/status` command registers itself when the bot logs in.

`npm run check` does a single check without Discord. `npm test` runs the tests.

Under pm2: `pm2 start ecosystem.config.js && pm2 save`.

## License

[MIT](https://choosealicense.com/licenses/mit/)
