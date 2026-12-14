# Installing the Migraine Barometer cards

The card is one JavaScript file, `migraine-barometer-cards.js`. Home
Assistant serves it from your own configuration folder, and the card loads
nothing from the internet.

Menu names below are from Home Assistant 2026.12 in English.

## 1. Before you start
- **Home Assistant 2026.12 or later.**
- **Migraine Barometer integration 0.1.0 or later**, set up with at least
  one person. The card finds people through the integration.
- **An administrator account.** Only admins can add resources and edit
  dashboards.

## 2. Install it by hand
The Marketplace (HACS) is easier and offers updates: see section 6. To
install the file yourself instead:

1. **Get the file.** Download `migraine-barometer-cards.js` from the latest
   release on the cards' GitHub page.
2. **Put it in Home Assistant's `www` folder.** Copy it to
   `<config>/www/migraine-barometer-cards/migraine-barometer-cards.js`.
   - `<config>` is the folder that holds `configuration.yaml`.
   - Create the `www` and `migraine-barometer-cards` folders if they don't
     exist.
   - Use whichever way you normally reach that folder, such as the File
     editor or Samba app.
   - If you had to create `www`, restart Home Assistant once (Settings >
     System > the power button at the top right > Restart Home Assistant)
     so it starts serving it.
3. **Tell your dashboards about it.**
   1. Go to **Settings > Dashboards**, open the three-dots menu at the top
      right and choose **Resources**.
   2. Press **Add resource** and fill in:
      - **URL:** `/local/migraine-barometer-cards/migraine-barometer-cards.js?v=0.1.0`.
        Use the version you installed: the `?v=` part tells browsers the
        file is new.
      - **Resource type:** **JavaScript module**
   3. Press **Create**.
   - In Home Assistant 2026.12 the Resources page is in that menu for every
     admin. Older versions showed it only with **Advanced mode** turned on
     in your user profile.
   - If the page says your resources are in YAML mode, add the same URL
     under `lovelace: resources:` in `configuration.yaml` instead, with
     `type: module`, then restart Home Assistant.
4. **Load it.**
   - **In a browser:** do a hard refresh (Ctrl+Shift+R, or Cmd+Shift+R on a
     Mac).
   - **In the iPhone or iPad app:** fully close the app and reopen it. If
     the card still doesn't load, use Settings > Companion app > Debugging >
     **Reset frontend cache**, then reopen the app.
   - **In the Android app:** close and reopen the app. If it still shows
     the old card, clear the app's cache in Android's own app settings.

## 3. Add the card to a dashboard
Choose one of these two ways:

- **Make the whole dashboard (easiest).**
  1. In Settings > Devices & services > Migraine Barometer, open the
     place's device and press **Get dashboard**.
  2. A notification appears with the dashboard text: one view per person,
     each holding this card for that person.
  3. Go to Settings > Dashboards > **Add dashboard** > **New dashboard from
     scratch**, give it a title and press **Create**.
  4. Open the new dashboard, press the pencil, then the three-dots menu >
     **Raw configuration editor**.
  5. Paste the whole text over what's there, and press **Save**.
- **Add the card yourself.**
  1. Open a dashboard, press the pencil, then **Add card**.
  2. Search for "Migraine Barometer Log" and pick it.
  3. Choose the **Person**. **Calm colors** is optional: it makes the card
     dim navy and amber, inside the card only.
  4. Press **Save**.

  In YAML it looks like this, where "alex" stands for your person:

  ```yaml
  type: custom:migraine-barometer-log-card
  person: binary_sensor.alex_attack_in_progress
  calm: false
  ```

  `person` is that person's **Attack in progress** entity. Pick it in the
  card's editor rather than typing it, so a renamed entity is still right.

## 4. Update to a new version
1. Replace the file in `<config>/www/migraine-barometer-cards/` with the new
   one.
2. In **Settings > Dashboards > ⋮ > Resources**, open the card's resource
   and change the `?v=` number to the new version, for example
   `?v=0.1.1`. Press **Update**.
3. Hard-refresh the browser. On a phone, reset the frontend cache as in
   step 4 of section 2.

If nothing seems to have changed, it's almost always the cache. Check
the `?v=` number first, then refresh or reset the cache on every device.

## 5. Remove it
1. **Remove the cards first.**
   - On each dashboard that uses the card, press the pencil, open the
     card's three-dots menu and choose **Delete**.
   - For a dashboard made with Get dashboard, delete that dashboard
     instead: Settings > Dashboards, open it in the list, then **Delete**.
   - In the **Raw configuration editor**, the card is each block that
     starts with `type: custom:migraine-barometer-log-card`.
2. **Delete the resource.** In Settings > Dashboards > ⋮ > **Resources**,
   open the card's resource and press **Delete**.
3. **Delete the file.** Delete the `<config>/www/migraine-barometer-cards/`
   folder.
4. Hard-refresh the browser, and reset the cache on phones.

If you remove the resource but leave a card on a dashboard, that card
shows "Custom element doesn't exist: migraine-barometer-log-card". Delete it
as in step 1. Your migraine log isn't affected: it's kept by the
integration, not the card.

## 6. Install with the Marketplace instead
1. Open the Marketplace's menu, choose **Custom repositories**, and add
   `https://github.com/ZinTheDog/migraine-barometer-cards` with the type
   **Dashboard**.
2. Download **Migraine Barometer Cards**.

The Marketplace puts the file in
`<config>/www/community/migraine-barometer-cards/` and adds this resource
for you:
`/local/community/migraine-barometer-cards/migraine-barometer-cards.js`.
It also offers updates, so you don't change `?v=` yourself.

**Don't have both resources at once.** The manual resource
(`/local/migraine-barometer-cards/...`) and the Marketplace one each load
the card; whichever loads first wins, so you may keep seeing an old
version after an update. If you installed by
hand before, delete your own resource (step 5) and the
`<config>/www/migraine-barometer-cards/` folder first, then hard-refresh.

## 7. Troubleshooting

**"Configuration error" or "Custom element doesn't exist: migraine-barometer-log-card"**
Right after installing, this usually means the page or app was already open
and hasn't loaded the card yet. Reload the page, or fully close and reopen
the app. If it's still there, the dashboard can't find the card. Check that:
- the file is at `<config>/www/migraine-barometer-cards/migraine-barometer-cards.js`
  (the folder and file names are exact, in lower case);
- the resource URL starts with `/local/`, not `/config/www/`, and its type
  is **JavaScript module**;
- you've hard-refreshed (or reset the frontend cache in the phone app).

If you created the `www` folder just now, restart Home Assistant once.

**The old version still shows**
- Raise the `?v=` number in the resource, then hard-refresh.
- On phones, reset the frontend cache in the Companion app.
- If several devices use the card, each one needs this once.

**No people in the card's Person list, or "Can't find the Migraine Barometer person"**
- The integration isn't set up, or has no people yet. Add a person under
  Settings > Devices & services > Migraine Barometer > **Add person**.
- The integration is older than the card. Update it and restart Home
  Assistant.
- The person's **Attack in progress** entity is disabled. Enable it under
  the person's device.
- If the person was removed and added again, pick them again in the card's
  settings.

**"Some features need Migraine Barometer 0.1.0 or later"**
The integration is too old for the card. Update it.
