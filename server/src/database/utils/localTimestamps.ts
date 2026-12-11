import { Schema } from 'mongoose';

/**
 * Local-time copies of timestamps (Emily, LA, 2026-12-11): every timestamp stays
 * stored in UTC (createdAt, updatedAt, deletedAt), and a matching "<field>Local"
 * string holds the same moment in the site's local time zone, e.g.
 * createdAtLocal: "2026-12-11 11:22:06 PST". The app reads the UTC fields; the
 * Local fields are for people reading the database or exports.
 */

export const LOCAL_TIMEZONE = process.env.TIMEZONE || 'America/Los_Angeles';

/** "2026-12-11 11:22:06 PST" in the given time zone; null for no date. */
export function formatLocalTimestamp(
	value: unknown,
	timeZone: string = LOCAL_TIMEZONE
): string | null {
	if (value === null || value === undefined) return null;
	const date = value instanceof Date ? value : new Date(value as string);
	if (isNaN(date.getTime())) return null;
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23',
		timeZoneName: 'short'
	}).formatToParts(date);
	const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
	return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} ${get('timeZoneName')}`;
}

export const localFieldName = (field: string) => `${field}Local`;

const UPDATE_HOOKS = [
	'findOneAndUpdate',
	'updateOne',
	'updateMany',
	'findOneAndReplace',
	'replaceOne'
] as const;

/**
 * Add "<field>Local" strings for the given Date fields and keep them in step on
 * save and on update queries. Register after the schema's timestamps option so
 * Mongoose has already set createdAt/updatedAt when these hooks run.
 */
export function addLocalTimestamps(
	schema: Schema,
	fields: string[],
	hidden: string[] = []
): void {
	schema.add(
		Object.fromEntries(
			fields.map(field => [
				localFieldName(field),
				{ type: String, default: null, select: !hidden.includes(field) }
			])
		)
	);

	schema.pre('save', function (next) {
		for (const field of fields) {
			if (this.isNew || this.isModified(field)) {
				this.set(
					localFieldName(field),
					formatLocalTimestamp(this.get(field))
				);
			}
		}
		next();
	});

	for (const hook of UPDATE_HOOKS) {
		schema.pre(hook, function (next) {
			const update = this.getUpdate() as Record<string, any> | null;
			if (!update || Array.isArray(update)) return next();
			const set = (update.$set ??= {});
			for (const field of fields) {
				const value =
					field in set
						? set[field]
						: field in update
							? update[field]
							: undefined;
				if (value !== undefined) {
					set[localFieldName(field)] = formatLocalTimestamp(value);
				}
			}
			if (Object.keys(set).length === 0) delete update.$set;
			next();
		});
	}
}
