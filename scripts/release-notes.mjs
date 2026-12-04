import fs from "node:fs";
import { APP_VERSION, getPublicReleaseNotes } from "../lib/core/version.mjs";

const changelog = fs.readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
console.log(getPublicReleaseNotes(changelog, APP_VERSION));
