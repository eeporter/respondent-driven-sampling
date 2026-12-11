import { describe, expect, test } from '@jest/globals';

import Seed from '@/database/seed/mongoose/seed.model';
import Survey from '@/database/survey/mongoose/survey.model';
import User from '@/database/user/mongoose/user.model';
import { formatLocalTimestamp } from '@/database/utils/localTimestamps';

describe('formatLocalTimestamp', () => {
	test('Pacific standard time', () => {
		expect(
			formatLocalTimestamp(
				new Date('2026-12-11T19:22:06Z'),
				'America/Los_Angeles'
			)
		).toBe('2026-12-11 11:22:06 PST');
	});

	test('Pacific daylight time and the previous local day', () => {
		expect(
			formatLocalTimestamp('2026-07-02T03:05:00Z', 'America/Los_Angeles')
		).toBe('2026-07-01 20:05:00 PDT');
	});

	test('missing or bad dates give null', () => {
		expect(formatLocalTimestamp(null)).toBeNull();
		expect(formatLocalTimestamp(undefined)).toBeNull();
		expect(formatLocalTimestamp('not a date')).toBeNull();
	});
});

describe('models carry local-time fields', () => {
	test.each([
		[Survey, ['createdAtLocal', 'updatedAtLocal', 'deletedAtLocal']],
		[User, ['createdAtLocal', 'updatedAtLocal', 'deletedAtLocal']],
		[Seed, ['createdAtLocal']]
	])('%p', (model, paths) => {
		for (const path of paths) {
			expect(model.schema.path(path)).toBeDefined();
		}
	});
});
