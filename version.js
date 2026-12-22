'use strict';
// The one source for Grabbit's release version label (3.1.1 U1).
//
// Before this, the label was copied by hand into the hub shell (title,
// brand, footer), the dashboard lead and the README badge, and the copies
// were left at 3.0 / v3.0.4 through the whole 3.1 release, while
// package.json said 0.1.0. Nothing read any of them, so nothing noticed.
//
// Now: server.js stamps SERIES_LABEL / VERSION_LABEL into the hub shell
// it serves and reports VERSION from /api/config and /api/health, and
// test/version-labels.test.js pins package.json, package-lock.json and
// the README badge to this value. A release bump edits this file (and
// the pinned copies the test names) and nothing else.
//
// This is the product version, not the build identity: release.js still
// owns the commit sha (RELEASE_SHA), which may be null on a build that
// was not stamped.
const VERSION = '3.2.15';
const [major, minor] = VERSION.split('.');
const SERIES_LABEL = `Grabbit ${major}.${minor}`;
const VERSION_LABEL = `v${VERSION}`;

module.exports = { VERSION, SERIES_LABEL, VERSION_LABEL };
