// Server-side default timezone from environment, with fallback
export const DEFAULT_TIMEZONE =
	typeof process !== 'undefined' && process.env?.TIMEZONE
		? process.env.TIMEZONE
		: 'America/Los_Angeles';

export const ACCESS_WINDOW_HOURS = 24;

/**
 * Mongo query filter: the given field is within the last 24 hours (a rolling
 * window, not a calendar day), so staff keep access to a survey for a full day
 * after it is started, whatever the time zone (Emily, LA, 2026-12-11).
 * No upper bound, so an ability built earlier still covers surveys started since.
 * @param _timezone - unused; kept so callers need not change
 */
export function isWithinLast24Hours(fieldName: string, _timezone?: string) {
	return {
		[fieldName]: {
			$gte: new Date(Date.now() - ACCESS_WINDOW_HOURS * 60 * 60 * 1000)
		}
	};
}

export function hasSameLocation(locationObjectId: string): {
	locationObjectId: string;
} {
	return {
		locationObjectId
	};
}

export function isSelf(userObjectId: string): { _id: string } {
	return {
		_id: userObjectId
	};
}

export function isCreatedBySelf(userObjectId: string): {
	createdByUserObjectId: string;
} {
	return {
		createdByUserObjectId: userObjectId
	};
}

export function hasRole(roles: string[]): { role: { $in: string[] } } {
	return {
		role: { $in: roles }
	};
}
