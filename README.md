# Partiamo

Finds the cheapest and most comfortable trip from Torino or Milano, counting flights and the bus to the airport. You choose whether to arrive by day or at night.

**Start:** double-click `Start.command`. It opens http://localhost:4173. Keep the small window open while you use it. Needs Node.js 20 or newer.

**As a website:** GitHub Pages can serve this folder as it is (Settings, Pages, branch `main`, folder `/`). Searches then run in the visitor's browser with live prices, and tracked trips stay in that browser.

**On your phone:** double-click `Start for phone.command` instead, then open the address it shows on a phone on the same Wi-Fi. The address ends in a private code. If macOS asks whether Node may accept incoming connections, choose Allow.

**Edit travel times or add cities:** `lib/places.mjs`
**Your saved data (price history, tracked trips, optional API key):** the `data` folder, only on this computer
**Design:** `index.html`, with a fallback font in `fonts` for devices without Avenir Next
**Tests:** `npm test`

Prices come from public Ryanair, Volotea and FlixBus web services, and from Kiwi.com's public search service for AI assistants (Wizz Air, easyJet and other airlines). They are unofficial for this use and can change without notice.
