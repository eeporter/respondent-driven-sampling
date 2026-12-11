#!/usr/bin/env tsx
/**
 * Fill in the "<field>Local" local-time copies (e.g. createdAtLocal) on records
 * saved before they existed. UTC fields are not changed. Safe to run again.
 * Usage: npm run backfill-local-times        (server/.env)
 *        npm run backfill-local-times:test   (server/.env.test)
 */
import mongoose from 'mongoose';

import connectDB from '@/database';
import {
	formatLocalTimestamp,
	localFieldName
} from '@/database/utils/localTimestamps';

const COLLECTIONS: Record<string, string[]> = {
	surveys: ['createdAt', 'updatedAt', 'deletedAt'],
	users: ['createdAt', 'updatedAt', 'deletedAt'],
	seeds: ['createdAt']
};

async function backfill(): Promise<void> {
	await connectDB();
	console.log(`Connected to database "${process.env.MONGO_DB_NAME}"`);
	const db = mongoose.connection.db!;
	for (const [name, fields] of Object.entries(COLLECTIONS)) {
		const collection = db.collection(name);
		const projection = Object.fromEntries(fields.map(f => [f, 1]));
		let ops: any[] = [];
		let updated = 0;
		for await (const doc of collection.find({}, { projection })) {
			const $set = Object.fromEntries(
				fields.map(f => [
					localFieldName(f),
					formatLocalTimestamp(doc[f])
				])
			);
			ops.push({
				updateOne: { filter: { _id: doc._id }, update: { $set } }
			});
			if (ops.length === 500) {
				updated += (await collection.bulkWrite(ops)).modifiedCount;
				ops = [];
			}
		}
		if (ops.length)
			updated += (await collection.bulkWrite(ops)).modifiedCount;
		console.log(`${name}: ${updated} record(s) updated`);
	}
}

backfill()
	.catch(error => {
		console.error('Error:', error instanceof Error ? error.message : error);
		process.exitCode = 1;
	})
	.finally(() => mongoose.connection.close());
