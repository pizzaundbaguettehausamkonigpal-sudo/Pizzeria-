// Code-Prüfung für den Server-Code (läuft automatisch bei jedem Pull Request, siehe .github/workflows/tests.yml).
// Wichtigste Regel: kein Name darf verwendet werden, der nicht importiert/definiert ist (sonst Fehler erst im Betrieb).
const g = (names) => Object.fromEntries(names.split(" ").map((n) => [n, "readonly"]));
export default [
  {
    files: ["src/**/*.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: g("Response Request Headers URL URLSearchParams fetch crypto caches console TextEncoder TextDecoder AbortSignal btoa atob setTimeout clearTimeout Intl FormData Blob structuredClone"),
    },
    rules: { "no-undef": "error", "no-unused-vars": ["warn", { vars: "all", args: "none", caughtErrors: "none" }] },
  },
];
