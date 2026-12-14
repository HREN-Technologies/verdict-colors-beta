<div align="center">
  <a href="https://github.com/HREN-Technologies"><img src="assets/hren-technologies.png" width="160" alt="HREN Technologies — original brand logo"></a>
  <h1>Verdict Colors</h1>
  <p><strong>A clear speed indicator for choosing a torrent release.</strong></p>
  <p><img src="assets/version.svg" alt="Version 1.0.0-beta"> <img src="assets/platform.svg" alt="Platform Lampa"> <img src="assets/status.svg" alt="Status BETA"></p>
  <p>A Lampa plugin by HREN Technologies</p>
  <p><a href="README.md">Русский</a> · <strong>English</strong></p>
  <p><a href="#installation">Installation</a> · <a href="#in-action">Screenshot</a> · <a href="https://github.com/HREN-Technologies/verdict-colors-beta/issues/new/choose">Feedback</a></p>
</div>

> **BETA · 1.0.0-beta.** Experimental software: errors and compatibility issues are possible. Colours offer guidance about network conditions; they do not guarantee playback.

## Installation

**Short URL: [https://is.gd/vcbeta](https://is.gd/vcbeta)**

**Permanent URL:**

[https://hren-technologies.github.io/verdict-colors-beta/verdict.js](https://hren-technologies.github.io/verdict-colors-beta/verdict.js)

```text
https://is.gd/vcbeta
```

1. Open **Lampa → Settings → Extensions → Add plugin**.
2. Paste either URL above. Add only one entry.
3. Confirm and **restart Lampa completely**.
4. Open a movie → **Torrents** to see coloured badges beside releases.

If the extension appears as “Untitled”, name it **Verdict Colors** through **Edit → Change name**. Menu labels may vary between Lampa builds.

### Removal

1. Open **Lampa → Settings → Extensions**.
2. Find **Verdict Colors**, or the entry matching either installation URL above.
3. Open its menu, select **Delete**, and confirm.
4. Restart Lampa completely. If you added both URLs, remove both entries.

## What Verdict Colors does

The plugin helps you compare torrent releases in Lampa by matching connection speed against file bitrate and considering seed count. A short verdict appears directly in the list, reducing the need to compare numbers manually.

- **Quicker selection:** a coloured badge and card stripe highlight potentially demanding releases.
- **Readable indicators:** bitrate, seed count and size are tinted to match the verdict.
- **Bandwidth headroom:** the algorithm leaves part of the measured capacity available.
- **Visible uncertainty:** a grey badge indicates insufficient data.

## Understanding the colours

| Indicator | Meaning | Interpretation |
| :--- | :--- | :--- |
| 🟢 | **Good** («Хорошо») | Available data suggests the bitrate fits the connection with headroom; seed count does not downgrade it. |
| 🟡 | **Borderline** («На грани») | Limited headroom or few seeds; buffering is possible. |
| 🔴 | **Won’t play** («Не пойдёт») | The calculation suggests insufficient bandwidth or no seeds. This is a verdict label, not proof that playback is impossible. |
| ⚪ | **Insufficient data** | Not enough information for a confident estimate. The 1.0.0-beta interface labels this «Нет данных» (“No data”). |

## In action

An actual screenshot of the plugin running in Lampa, showing green and yellow badges, coloured stripes and tinted values. Click to view the full image.

[![Verdict Colors in Lampa’s torrent list, showing Good and Borderline badges](screenshots/torrents.png)](screenshots/torrents.png)

## How the estimate works

The baseline algorithm uses a connection speed test against `speed.cloudflare.com`, bitrate displayed by Lampa and the available seed count. The speed test consumes internet traffic.

| Criterion | Baseline verdict |
| :--- | :--- |
| Bitrate ≤ 65% of measured speed | 🟢 Good |
| Bitrate > 65% and ≤ 95% of speed | 🟡 Borderline |
| Bitrate > 95% of speed | 🔴 Won’t play |
| 0 seeds | 🔴 Won’t play |
| 1–7 seeds | At best 🟡 Borderline |
| 8 or more seeds | No downgrade to the bandwidth verdict |

The worst available criterion determines the result. If bitrate is missing, the algorithm may estimate it from file size and runtime; an unknown runtime defaults to **120 minutes**. This makes the estimate less accurate. Insufficient data may produce a grey badge.

### TorrServer: experimental evaluation

The plugin implements actual torrent speed collection through TorrServer during playback and buffer state analysis. Measurement collection has been confirmed in testing, but **the resulting badge with the “fact” suffix has not been visually confirmed on the device**. This feature must not be treated as a verified playback guarantee.

## BETA limitations

- **Codec, HDR and device capabilities are not considered.** Even a green release may fail to play on a particular TV.
- A Cloudflare speed test does not measure download speed from peers. Seed count does not guarantee their speed or availability either.
- Bitrate is an average estimate: short peaks and network fluctuations can still cause buffering.
- Confirmed device testing used a Philips UHD Android TV running Android 11 and Lampa `ru.twicker.lampa`. Samsung Tizen, LG webOS and Windows are untested.
- The estimate targets movies; TV series, continuous operation beyond 30 minutes and gigabit connections are untested.
- The plugin depends on Lampa’s internal markup; updates may break its display.
- Thresholds were tuned for a connection of about 40 Mbit/s. This version has no threshold settings UI.

## Feedback

Found a bug or have an idea? [Open a GitHub Issue](https://github.com/HREN-Technologies/verdict-colors-beta/issues/new/choose) using **“Ошибка / Bug report”** or **“Предложение / Feature request”**. Russian and English are welcome.

For bugs, include your device model, OS, Lampa version, plugin version **1.0.0-beta**, reproduction steps, expected behaviour and actual result. For incorrect verdicts, include bitrate, seed count, measured speed and badge colour.

Before sharing screenshots or logs, remove personal information, IP addresses, tokens, passwords and private server URLs.

**If Verdict Colors helps you, give this repository a ⭐ to help others discover it.**

---

Built by **[HREN Technologies](https://github.com/HREN-Technologies)** for Lampa. The plugin does not store or distribute media content. A project license has not yet been agreed.
