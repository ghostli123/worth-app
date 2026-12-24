# worth-app

A phone app that judges a purchase by what it is worth to me, not by its regular price. It is a web page made for the iPhone Home Screen.

This repo has only the app. The settings and purchases stay in a private repo, `ghostli123/worth`, which the app reaches with a GitHub token kept on the phone.

## Install

1. Open <https://ghostli123.github.io/worth-app/> in Safari.
2. Tap Share, then **Add to Home Screen**.
3. Open Worth from the Home Screen and follow the steps to connect it.

## Develop

`rules.js` repeats the rules in `buy.py` from the `worth` repo, so change both together. The tests compare them and need `worth` checked out next to this repo.

```sh
node --test
python3 -m http.server   # then open http://localhost:8000
```
