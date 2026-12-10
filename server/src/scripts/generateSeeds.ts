#!/usr/bin/env tsx
/**
 * Script to generate N seeds for a given location
 * Usage: npm run generate-seeds -- <hubName|objectId> <count>
 * Example: npm run generate-seeds -- "Main Hub" 10
 * Example: npm run generate-seeds -- 507f1f77bcf86cd799439011 10
 *
 * LA seeds by Service Planning Area (SPA): codes start with "S" + the SPA number
 * (e.g. S3A9F21C), the SPA is saved on each seed, the seed's home site is the first
 * active hub named "SPA <n> - ...", and each SPA gets its own PDF labelled "Seed - SPA <n>".
 * Usage: npm run generate-seeds -- --spa <n> <count>
 * Usage: npm run generate-seeds -- --spa-counts "1=80,2=40,3=30"
 *
 * `generate-seeds` reads server/.env; `generate-seeds:test` reads server/.env.test.
 * Coupon text comes from coupon-templates/, chosen by COUPON_TEMPLATE (see couponTemplate.ts).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

import connectDB from '@/database';
import Location from '@/database/location/mongoose/location.model';
import Seed, { ISeed } from '@/database/seed/mongoose/seed.model';
import {
	generateUniqueSpaSeedCode,
	generateUniqueSurveyCode
} from '@/database/survey/survey.controller';

import { assertPdfTemplate, renderPdfCoupons } from './couponPdf';
import {
	assertCouponFits,
	drawCouponPage,
	loadCouponTemplateFromEnv,
	LoadedCouponTemplate
} from './couponTemplate';

// Get current directory
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Output path
const seedsOutputDir = path.join(__dirname, 'seeds');

// QR code size, and the page height taken by the QR code plus its coupon code line
const qrSize = 100;
const codeBlockHeight = qrSize + 15 + 50;

// ===== PDF Generation Helper Functions =====

function createOutputDirectory(): string {
	if (!fs.existsSync(seedsOutputDir)) {
		fs.mkdirSync(seedsOutputDir, { recursive: true });
	}
	return seedsOutputDir;
}

function generateTimestampFilename(
	locationName: string,
	outputDir: string
): string {
	const now = new Date();
	const timestamp = [
		now.getFullYear(),
		String(now.getMonth() + 1).padStart(2, '0'),
		String(now.getDate()).padStart(2, '0'),
		String(now.getHours()).padStart(2, '0'),
		String(now.getMinutes()).padStart(2, '0'),
		String(now.getSeconds()).padStart(2, '0')
	].join('');
	const sanitizedLocationName = locationName
		.replace(/[^a-z0-9]/gi, '-')
		.toLowerCase();
	const filename = `seeds-${sanitizedLocationName}-${timestamp}.pdf`;
	return path.join(outputDir, filename);
}

async function generateQRCodeBuffer(
	surveyCode: string,
	qrSize: number
): Promise<Buffer> {
	// Encode only the coupon code (no URL) so QR codes work across any deployment
	const qrDataUrl = await QRCode.toDataURL(surveyCode, {
		width: qrSize,
		margin: 1,
		errorCorrectionLevel: 'M'
	});
	return Buffer.from(qrDataUrl.split(',')[1], 'base64');
}

async function addQRCodePage(
	doc: PDFKit.PDFDocument,
	surveyCode: string,
	couponTemplate: LoadedCouponTemplate,
	isFirstPage: boolean
): Promise<void> {
	if (!isFirstPage) {
		doc.addPage();
	}

	const pageWidth = doc.page.width;
	const margin = 50;
	const contentWidth = pageWidth - margin * 2;

	const qrBuffer = await generateQRCodeBuffer(surveyCode, qrSize);

	drawCouponPage(doc, couponTemplate, currentY => {
		// QR Code and Coupon Code
		doc.image(qrBuffer, (pageWidth - qrSize) / 2, currentY, {
			width: qrSize,
			height: qrSize
		});

		currentY += qrSize + 15;

		doc.fontSize(16)
			.font('Helvetica-Bold')
			.text(`Coupon Code: ${surveyCode}`, margin, currentY, {
				align: 'center',
				width: contentWidth
			});

		return currentY + 50;
	});
}

async function generatePDF(
	seeds: ISeed[],
	locationName: string,
	couponTemplate: LoadedCouponTemplate,
	label?: string
): Promise<void> {
	const outputDir = createOutputDirectory();
	const filepath = generateTimestampFilename(locationName, outputDir);

	if (couponTemplate.pdfPath) {
		const codes = seeds.map(seed => seed.surveyCode);
		fs.writeFileSync(
			filepath,
			await renderPdfCoupons(
				couponTemplate,
				codes,
				codes.map(() => label ?? null)
			)
		);
		console.log(`\n✓ PDF generated: ${filepath}`);
		console.log(
			`  Contains ${seeds.length} coupon(s) from template "${couponTemplate.name}"`
		);
		return;
	}

	// Create PDF document
	const doc = new PDFDocument({
		size: 'LETTER',
		margin: 50
	});

	const stream = fs.createWriteStream(filepath);
	doc.pipe(stream);

	// Generate one page per seed
	for (let i = 0; i < seeds.length; i++) {
		await addQRCodePage(doc, seeds[i].surveyCode, couponTemplate, i === 0);
	}

	doc.end();

	// Wait for stream to finish
	await new Promise<void>((resolve, reject) => {
		stream.on('finish', () => resolve());
		stream.on('error', reject);
	});

	console.log(`\n✓ PDF generated: ${filepath}`);
	console.log(`  Contains ${seeds.length} QR code(s), one per page`);
}

// ===== Seed Generation Helper Functions =====

function isValidObjectId(identifier: string): boolean {
	return (
		mongoose.Types.ObjectId.isValid(identifier) &&
		/^[0-9a-fA-F]{24}$/.test(identifier)
	);
}

async function findLocationByIdentifier(locationIdentifier: string) {
	const isObjectId = isValidObjectId(locationIdentifier);

	let location;
	if (isObjectId) {
		console.log(
			`Looking up location with ObjectId: "${locationIdentifier}"...`
		);
		location = await Location.findById(locationIdentifier);
	} else {
		console.log(
			`Looking up location with hubName: "${locationIdentifier}"...`
		);
		location = await Location.findOne({ hubName: locationIdentifier });
	}

	if (!location) {
		const idType = isObjectId ? 'ObjectId' : 'hubName';
		throw new Error(
			`Location with ${idType} "${locationIdentifier}" not found`
		);
	}

	console.log(`Found location: ${location.hubName} (${location._id}) ✓\n`);
	return location;
}

async function createSeed(
	surveyCode: string,
	locationId: mongoose.Types.ObjectId,
	index: number,
	total: number,
	spa?: number
): Promise<ISeed> {
	try {
		const seed = await Seed.create({
			surveyCode,
			locationObjectId: locationId,
			isFallback: false,
			...(spa !== undefined && { spa })
		});

		console.log(
			`  [${index + 1}/${total}] Created seed: ${seed.surveyCode} (${seed._id})`
		);
		return seed;
	} catch (error) {
		console.error(
			`  [${index + 1}/${total}] Failed to create seed:`,
			error
		);
		throw error;
	}
}

async function generateSeedsForLocation(
	location: { _id: mongoose.Types.ObjectId; hubName: string },
	count: number,
	spa?: number
): Promise<ISeed[]> {
	console.log(`Generating ${count} seed(s)...\n`);
	const createdSeeds: ISeed[] = [];

	for (let i = 0; i < count; i++) {
		const surveyCode =
			spa === undefined
				? await generateUniqueSurveyCode()
				: await generateUniqueSpaSeedCode(spa);
		const seed = await createSeed(surveyCode, location._id, i, count, spa);
		createdSeeds.push(seed);
	}

	return createdSeeds;
}

function printSeedsSummary(seeds: ISeed[], locationName: string): void {
	console.log(
		`\n✓ Successfully generated ${seeds.length} seed(s) for location "${locationName}"`
	);
	console.log('\nGenerated Survey Codes:');
	seeds.forEach((seed, index) => {
		console.log(`  ${index + 1}. ${seed.surveyCode}`);
	});
}

/** First active hub in an SPA, by name: "SPA 3 - ..." */
async function findSpaHub(spa: number) {
	const hubs = await Location.find({
		hubName: new RegExp(`^SPA ${spa} - `),
		retired: { $ne: true }
	}).sort({ hubName: 1 });
	if (hubs.length === 0) {
		throw new Error(`No active hub named "SPA ${spa} - ..." found`);
	}
	return hubs[0];
}

/** What to make seeds for: one survey site, or counts per SPA. */
type SeedTarget =
	| { kind: 'location'; identifier: string; count: number }
	| { kind: 'spa'; counts: Map<number, number> };

async function generateSeeds(target: SeedTarget): Promise<void> {
	try {
		// Check the coupon template before creating any seeds, so a bad template
		// cannot leave seeds in the database without a printable PDF.
		const couponTemplate = loadCouponTemplateFromEnv(__dirname);
		if (couponTemplate.pdfPath) {
			await assertPdfTemplate(couponTemplate);
		} else {
			assertCouponFits(couponTemplate, codeBlockHeight);
		}

		console.log('Connecting to database...');
		await connectDB();
		console.log(`Connected to database "${process.env.MONGO_DB_NAME}" ✓\n`);

		if (target.kind === 'location') {
			const location = await findLocationByIdentifier(target.identifier);
			const createdSeeds = await generateSeedsForLocation(
				location,
				target.count
			);

			printSeedsSummary(createdSeeds, location.hubName);

			console.log('\n📄 Generating PDF with QR codes...');
			await generatePDF(createdSeeds, location.hubName, couponTemplate);
			return;
		}

		// Find every SPA's hub first, so a missing one stops the run before any seeds exist
		const batches = [];
		for (const [spa, count] of target.counts) {
			batches.push({ spa, count, hub: await findSpaHub(spa) });
		}
		for (const { spa, count, hub } of batches) {
			console.log(
				`\n== SPA ${spa}: ${count} seed(s), home site "${hub.hubName}" ==`
			);
			const createdSeeds = await generateSeedsForLocation(
				hub,
				count,
				spa
			);
			printSeedsSummary(createdSeeds, `SPA ${spa}`);
			await generatePDF(
				createdSeeds,
				`spa-${spa}`,
				couponTemplate,
				`Seed - SPA ${spa}`
			);
		}
	} catch (error) {
		console.error(
			'\n✗ Error:',
			error instanceof Error ? error.message : error
		);
		process.exit(1);
	} finally {
		await mongoose.connection.close();
		console.log('\nDatabase connection closed.');
		process.exit(0);
	}
}

const USAGE = [
	'Usage: npm run generate-seeds -- <hubName|objectId> <count>',
	'       npm run generate-seeds -- --spa <n> <count>',
	'       npm run generate-seeds -- --spa-counts "1=80,2=40,3=30"',
	'Example: npm run generate-seeds -- "Main Hub" 10'
].join('\n');

function fail(message: string): never {
	console.error(`Error: ${message}\n\n${USAGE}`);
	process.exit(1);
}

function positiveInt(value: string | undefined, what: string): number {
	const n = Number(value);
	if (!Number.isInteger(n) || n <= 0)
		fail(`${what} must be a positive whole number`);
	return n;
}

/** Read the command line into what to seed. */
function parseSeedArgs(args: string[]): SeedTarget {
	if (args[0] === '--spa') {
		if (args.length !== 3) fail('--spa needs an SPA number and a count');
		const spa = positiveInt(args[1], 'SPA');
		if (spa > 9) fail('SPA must be 1 to 9');
		return {
			kind: 'spa',
			counts: new Map([[spa, positiveInt(args[2], 'count')]])
		};
	}
	if (args[0] === '--spa-counts') {
		if (args.length !== 2)
			fail('--spa-counts needs one list like "1=80,2=40"');
		const counts = new Map<number, number>();
		for (const pair of args[1].split(',')) {
			const [spaStr, countStr] = pair.split('=').map(part => part.trim());
			const spa = positiveInt(spaStr, 'SPA');
			if (spa > 9) fail('SPA must be 1 to 9');
			if (counts.has(spa)) fail(`SPA ${spa} is listed twice`);
			counts.set(spa, positiveInt(countStr, `count for SPA ${spa}`));
		}
		return { kind: 'spa', counts };
	}
	if (args.length !== 2 || args[0].startsWith('--'))
		fail('give one survey site and a count');
	return {
		kind: 'location',
		identifier: args[0],
		count: positiveInt(args[1], 'count')
	};
}

generateSeeds(parseSeedArgs(process.argv.slice(2)));
