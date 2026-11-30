# Security

CarSense is a static web app with no server and no accounts. Settings, API keys and trips are stored only in the user's browser, and the app only reads data from the car.

## Reporting a problem

If you find a security issue (for example, a way for a web page or a dongle reply to run code in the app, or to read a user's stored API key), please report it privately using GitHub's **Report a vulnerability** button on the [Security tab](https://github.com/Staedia/carsense/security) rather than opening a public issue.

Please include what you found, how to reproduce it, and which browser and dongle you used. This is a side project, so replies may take a few days.

## Design notes

- No third-party scripts or dependencies.
- All text from the car, the AI and the user is escaped before it's shown.
- A Content Security Policy (in `app/index.html`) allows only the app's own scripts, and network connections only to known AI providers.
- API keys are "bring your own": stored in the user's browser and sent directly to the AI provider they chose. Users should create a dedicated key with a spending limit.
