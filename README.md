# worth-app

A phone app that records what I buy and shows how much free money is left this week. Type a price, tap a category, and it is saved. Each category has a weekly quota, and what isn't spent carries over. Quotas and categories can be changed in the app. Tapping a purchase changes or deletes it. It is a web page made for the iPhone Home Screen.

This repo has only the app. The settings and purchases stay in a private repo, `ghostli123/worth`, which the app reaches with a GitHub token kept on the phone.

## Install

1. Open <https://ghostli123.github.io/worth-app/> in Safari.
2. Tap Share, then **Add to Home Screen**.
3. Open Worth from the Home Screen and follow the steps to connect it.

Purchases and quotas are saved on the phone at once and sent to GitHub in the background, so it also works offline.

The app opens from a copy saved on the phone, and switches to a new version by itself when nobody has touched it for ten seconds, or the next time it is opened.

## Develop

The tests check that `buy.py` in the `worth` repo understands what the app saves, so they need `worth` checked out next to this repo.

```sh
node --test
python3 -m http.server   # then open http://localhost:8000
```
