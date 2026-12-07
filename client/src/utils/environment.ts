/**
 * Which deployment the browser is talking to.
 *
 * Production hostnames are listed explicitly and everything else - the test site,
 * a local dev server, any future preview - counts as test. The dangerous mistake is
 * a test site that looks like production, so an unknown host errs towards "test".
 */
// app.youthcount.org points at the TEST site (la-rds-test) until the official
// count. When it is switched to the official site (la-rds), add it back here in
// the same release.
const PRODUCTION_HOSTNAMES = ['la-rds.azurewebsites.net'];

export const isTestEnvironment = (): boolean =>
	!PRODUCTION_HOSTNAMES.includes(window.location.hostname.toLowerCase());
