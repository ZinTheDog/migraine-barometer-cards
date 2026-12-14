# Migraine Barometer Cards

Dashboard cards for
[Migraine Barometer](https://github.com/ZinTheDog/migraine-barometer), a Home
Assistant integration for logging migraine attacks.

> **Not medical advice.** The cards help you keep a record. They don't
> diagnose, predict or treat migraine.

## The Log card

Everything one person needs to log an attack, designed for a phone.

- **One big button:** "I'm having a migraine" starts the log and records the
  weather for you.
- **Clear next steps:** aura ended, headache eased, then conclude the log.
  You can leave and come back, and nothing is lost.
- **Quick medication logging**, from your own list, with the time filled in.
- **Short check-ins** about pain and how well you're managing. When both are
  back to normal, the card offers to conclude the log.
- **History:** edit, add or delete past attacks, and export them to CSV.
- **Calm colors:** an optional dim navy and amber look for when bright
  screens hurt.

![The Log card on a phone: the big "I'm having a migraine" button, the next steps while a log is open, and a check-in that offers to conclude the log](docs/images/log-card.png)

Calm colors, and History:

![The Log card in its dim navy and amber Calm colors, and the History screen for editing a past attack](docs/images/log-card-calm-history.png)

The screenshots use made-up data and Home Assistant's dark theme. The card
follows your own theme, light or dark.

## Coming in 0.2: the Forecast card

**Not included in this version.** The Forecast card will show the weather
changes ahead that studies link to migraine, with the reasons in plain
words. It describes the weather and isn't a prediction.

![The Forecast card planned for 0.2: the quick view on a Notable day, the quick view in Calm colors on a Very notable day, and the full view with the reasons, the next two days and an hourly chart](docs/images/forecast-card.png)

Also made-up data. It may still change before it's released.

## What you need

- **Home Assistant 2026.12 or newer.**
- **The Migraine Barometer integration**, set up with at least one person.
  Use the same or a newer version than the cards.

## Install

**With the Marketplace (HACS)**

[![Open this repository in the Marketplace (HACS) on your Home Assistant](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=ZinTheDog&repository=migraine-barometer-cards&category=plugin)

Or do it by hand: in the Marketplace, open the ⋮ menu > **Custom
repositories**, paste `https://github.com/ZinTheDog/migraine-barometer-cards`,
and choose the type **Dashboard**. Download **Migraine Barometer Cards**,
then reload the page. On a phone, fully close the Home Assistant app and
reopen it. Until you do, the card may only show "Configuration error".

**Without the Marketplace**

[docs/install.md](docs/install.md) explains how to copy the file yourself,
update it and remove it. Use one way or the other, not both, or an old
version may keep loading.

## Add the card

1. Open a dashboard and press the pencil, then **Add card**.
2. Pick **Migraine Barometer Log**.
3. Choose the person, and turn on **Calm colors** if you like.

For several people, add one card each. The integration can also make a whole
dashboard for you: on the place's device, press **Get dashboard**.

In YAML:

```yaml
type: custom:migraine-barometer-log-card
person: binary_sensor.alex_attack_in_progress
calm: false
```

| Option | What it does |
|---|---|
| `person` | Required. The person's **Attack in progress** entity. |
| `calm` | Optional. `true` uses the dim colors, inside the card only. Otherwise the card follows your Home Assistant theme. |

Medications, quiet hours and which details to ask about are set for each
person in the integration, not in the card.

## Privacy

- The card talks only to your own Home Assistant. It loads nothing from the
  internet and has no analytics.
- It stores nothing in your browser.
- It never shows coordinates.

The integration's
[README](https://github.com/ZinTheDog/migraine-barometer#privacy) explains
what it stores and sends.

## Help and feedback

If the card doesn't appear or an old version keeps showing, see
[Troubleshooting](docs/install.md#7-troubleshooting).

Found a problem or have an idea?
[Open an issue](https://github.com/ZinTheDog/migraine-barometer-cards/issues).
Issues are public, so please don't post anything about your health, and check
screenshots for names before you share them.

Bug reports and ideas are the best way to help. Please don't send code (pull
requests) for now.

This is an early release, so some things may still change between versions.
[CHANGELOG.md](CHANGELOG.md) lists what's new.

## License

Licensed under the [GNU General Public License v3.0](LICENSE) (GPL-3.0).
