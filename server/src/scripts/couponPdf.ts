/**
 * Renders coupons from a designed PDF template (coupon-templates/*.yaml with `pdf:`).
 *
 * Every page of the template is copied once per coupon. For seeds, each page's
 * `qrBoxes` get that seed's QR code with the code printed underneath; blank
 * coupons leave the boxes empty for a sticker. A box with `rotate: 90` is for a
 * design printed sideways: its QR code and text read from bottom to top.
 */
import fs from 'fs';
import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import QRCode from 'qrcode';

import { LoadedCouponTemplate, QrBox } from './couponTemplate';

const BOX_PADDING = 8;
const CODE_FONT_SIZE = 9;
const CODE_GAP = 3;

/**
 * Check the template PDF opens and every QR box sits inside its page.
 * @throws Error describing the first problem found.
 */
export async function assertPdfTemplate(
	loaded: LoadedCouponTemplate
): Promise<void> {
	const template = await loadTemplatePdf(loaded);
	const pageCount = template.getPageCount();

	loaded.template.qrBoxes?.forEach((box, i) => {
		if (
			!Number.isInteger(box.page) ||
			box.page < 1 ||
			box.page > pageCount
		) {
			throw new Error(
				`Coupon template "${loaded.name}" qrBoxes[${i}] is on page ${box.page}, but the PDF has ${pageCount} page(s)`
			);
		}
		const { width, height } = template.getPage(box.page - 1).getSize();
		const inside =
			box.x >= 0 &&
			box.y >= 0 &&
			box.width > 0 &&
			box.height > 0 &&
			box.x + box.width <= width &&
			box.y + box.height <= height;
		if (!inside) {
			throw new Error(
				`Coupon template "${loaded.name}" qrBoxes[${i}] falls outside its ${width}x${height}pt page`
			);
		}
		if (box.rotate !== undefined && box.rotate !== 0 && box.rotate !== 90) {
			throw new Error(
				`Coupon template "${loaded.name}" qrBoxes[${i}] rotate must be 0 or 90`
			);
		}
		if (qrSizeFor(box, 2) < 36) {
			throw new Error(
				`Coupon template "${loaded.name}" qrBoxes[${i}] is too small for a scannable QR code`
			);
		}
	});
}

/**
 * Build one PDF containing a full copy of the template per coupon.
 * @param codes - One survey code per coupon, or null for a blank coupon.
 * @param labels - Optional second line printed under each code (e.g. "Seed - SPA 3"),
 *   matched to codes by position.
 */
export async function renderPdfCoupons(
	loaded: LoadedCouponTemplate,
	codes: (string | null)[],
	labels: (string | null)[] = []
): Promise<Uint8Array> {
	const template = await loadTemplatePdf(loaded);
	const output = await PDFDocument.create();
	const font = await output.embedFont(StandardFonts.HelveticaBold);
	const pageIndices = template.getPageIndices();
	const boxes = loaded.template.qrBoxes ?? [];

	for (const [index, code] of codes.entries()) {
		const pages = await output.copyPages(template, pageIndices);
		pages.forEach(page => output.addPage(page));
		if (code === null) {
			continue;
		}
		const label = labels[index] ?? null;

		const qrPng = await output.embedPng(
			await QRCode.toBuffer(code, {
				type: 'png',
				width: 600,
				margin: 1,
				errorCorrectionLevel: 'M'
			})
		);

		for (const box of boxes) {
			const page = pages[box.page - 1];
			const pageHeight = page.getHeight();
			const rotated = box.rotate === 90;
			const lines = label ? [code, label] : [code];
			const qrSize = qrSizeFor(box, lines.length);
			// Lay the block out in the box's reading frame: u runs along the
			// text, v runs down the lines. For rotate 90 the text reads bottom
			// to top, so u points up the page and v points right.
			const frameWidth = rotated ? box.height : box.width;
			const frameHeight = rotated ? box.width : box.height;
			const blockHeight =
				qrSize + lines.length * (CODE_GAP + CODE_FONT_SIZE);
			const top = (frameHeight - blockHeight) / 2;
			const toPdf = (u: number, v: number) =>
				rotated
					? { x: box.x + v, y: pageHeight - (box.y + box.height - u) }
					: { x: box.x + u, y: pageHeight - (box.y + v) };
			const rotate = degrees(rotated ? 90 : 0);

			page.drawImage(qrPng, {
				...toPdf((frameWidth - qrSize) / 2, top + qrSize),
				width: qrSize,
				height: qrSize,
				rotate
			});
			lines.forEach((text, line) => {
				const width = font.widthOfTextAtSize(text, CODE_FONT_SIZE);
				page.drawText(text, {
					...toPdf(
						(frameWidth - width) / 2,
						top + qrSize + (line + 1) * (CODE_GAP + CODE_FONT_SIZE)
					),
					size: CODE_FONT_SIZE,
					font,
					color: rgb(0, 0, 0),
					rotate
				});
			});
		}
	}

	return output.save();
}

/** Largest square QR that fits in the box above the text lines. */
function qrSizeFor(box: QrBox, textLines = 1): number {
	const across = box.rotate === 90 ? box.height : box.width;
	const down = box.rotate === 90 ? box.width : box.height;
	return Math.min(
		across - BOX_PADDING * 2,
		down - BOX_PADDING * 2 - textLines * (CODE_GAP + CODE_FONT_SIZE)
	);
}

async function loadTemplatePdf(
	loaded: LoadedCouponTemplate
): Promise<PDFDocument> {
	if (!loaded.pdfPath) {
		throw new Error(`Coupon template "${loaded.name}" has no pdf`);
	}
	try {
		return await PDFDocument.load(fs.readFileSync(loaded.pdfPath));
	} catch (error) {
		throw new Error(
			`Coupon template "${loaded.name}" PDF could not be opened: ${error instanceof Error ? error.message : error}`
		);
	}
}
