import {
	Model,
	PageModel,
	QuestionPanelDynamicModel,
	QuestionSelectBase
} from 'survey-core';

// registers SurveyJS's Spanish strings (buttons, validation messages) for locale 'es'
import 'survey-core/i18n/spanish';

import { isTestEnvironment } from '@/utils/environment';
import { isReferralEligible } from '@/utils/referralEligibility';

import { SurveyDocument } from '@/types/Survey';

// registers the category headers used in long checkbox lists (question 64)
import './groupedChoices';

import surveyJsonData from './survey.json';
import { themeJson } from './surveyTheme';

// SurveyJS refuses to move on when someone picks "Other" and writes nothing, and
// offers no setting to change it: the "Other" item is hard-coded comment-required, and
// questions built as the respondent goes (repeating sections, table rows) rebuild it.
// The write-in is optional everywhere, so switch off the single check that
// raises that error - `hasEmptyComments` is used for nothing else in survey-core.
const selectBaseProto = QuestionSelectBase.prototype as unknown as {
	hasEmptyComments?: () => boolean;
};
if (typeof selectBaseProto.hasEmptyComments === 'function') {
	selectBaseProto.hasEmptyComments = () => false;
} else {
	console.warn(
		'survey-core no longer has hasEmptyComments: "Other" answers may again require text'
	);
}

/**
 * Answer key holding the page a survey was last left on. It is stored with the
 * answers so a survey continued later - possibly on another tablet - reopens where
 * the interviewer stopped, instead of back at the first page.
 */
export const LAST_PAGE_KEY = 'last_page_name';

/**
 * Answer key holding the language the respondent chose. Question text carries an
 * English default and a Spanish ("es") version; answers are stored in English either way.
 */
export const LANGUAGE_KEY = 'survey_language';

const applySurveyLanguage = (survey: Model) => {
	survey.locale = survey.getValue(LANGUAGE_KEY) === 'es' ? 'es' : '';
};

/**
 * Household counts (question 28) and the entry sections they drive. Each
 * section must end up with one entry per person counted; the survey JSON's
 * validators enforce that, and this keeps the number of entries in step so the
 * interviewer only has to fill them in.
 */
const HOUSEHOLD_ENTRY_SECTIONS: Record<string, string> = {
	Q23_U18: 'household_children',
	Q23_18p: 'household_adults'
};

const syncHouseholdEntries = (survey: Model, countName: string) => {
	const section = survey.getQuestionByName(
		HOUSEHOLD_ENTRY_SECTIONS[countName]
	) as QuestionPanelDynamicModel | null;
	if (!section) return;
	const count = Number(survey.getValue(countName));
	const target = Number.isFinite(count)
		? Math.min(Math.max(Math.floor(count), 0), section.maxPanelCount)
		: 0;
	// Add entries up to the count.
	if (section.panelCount < target) section.panelCount = target;
	// When the count goes down, drop trailing entries nobody has started; an entry
	// with answers is left for the interviewer to remove.
	while (section.panelCount > target) {
		const last = section.panels[section.panelCount - 1];
		if (!last || Object.keys(last.getValue() ?? {}).length > 0) break;
		section.removePanel(last, false);
	}
};

/**
 * Survey variable saying whether the answers so far earn referral coupons, using
 * the same rule as the coupon page. The outro uses it to mention coupons only to
 * respondents who will get them.
 */
const REFERRAL_ELIGIBLE_VARIABLE = 'referral_eligible';

const updateReferralEligible = (survey: Model) => {
	survey.setVariable(
		REFERRAL_ELIGIBLE_VARIABLE,
		isReferralEligible(survey.data)
	);
};

/**
 * Switches the survey's language whenever the language answer changes, keeps
 * the household entry sections in step with the household counts, and keeps the
 * referral eligibility variable current. Exported so the survey page can
 * re-attach it after clearing its own value handlers.
 */
export const attachLanguageHandler = (survey: Model) => {
	updateReferralEligible(survey);
	survey.onValueChanged.add((sender, options) => {
		updateReferralEligible(sender);
		if (options.name === LANGUAGE_KEY) applySurveyLanguage(sender);
		if (options.name in HOUSEHOLD_ENTRY_SECTIONS)
			syncHouseholdEntries(sender, options.name);
	});
};

const restoreLastPage = (survey: Model) => {
	const pageName = survey.data?.[LAST_PAGE_KEY];
	if (typeof pageName !== 'string') return;
	const page = survey.getPageByName(pageName);
	if (page && page.isVisible) {
		survey.currentPage = page;
	}
};

/**
 * Answer key listing questions the respondent was asked but left unanswered.
 * SurveyJS drops empty values from the answers entirely, so a skipped question and a
 * question never reached look identical. Recording the skips keeps a continued survey
 * from treating an intentionally blank page as one nobody has been through yet.
 */
export const SKIPPED_KEY = 'skipped_questions';

const SKIP_EXEMPT_TYPES = ['paneldynamic', 'matrixdynamic', 'matrixdropdown'];

/** Note every question left empty on the page being left behind. */
export const recordSkippedAnswers = (
	survey: Model,
	page: PageModel | null | undefined
) => {
	if (!page) return;

	const skippedNow = page.questions
		.filter(
			question =>
				question.isVisible &&
				!question.isReadOnly &&
				question.isEmpty() &&
				!SKIP_EXEMPT_TYPES.includes(question.getType())
		)
		.map(question => question.name);

	const previous: string[] = Array.isArray(survey.data?.[SKIPPED_KEY])
		? survey.data[SKIPPED_KEY]
		: [];
	// drop anything since answered, so the list always reflects the current answers
	const stillSkipped = previous.filter(name => {
		const question = survey.getQuestionByName(name);
		return !question || question.isEmpty();
	});
	const merged = Array.from(new Set([...stillSkipped, ...skippedNow])).sort();

	if (merged.length > 0 || previous.length > 0) {
		survey.setValue(SKIPPED_KEY, merged);
	}
};

/**
 * Colour-codes the long "where did you stay" dropdowns (Q2 last 30 days, Q3
 * last night) so surveyors can find an answer quickly: housed in black,
 * sheltered in blue, unsheltered in red. Declined / Don't know keep the normal
 * colour.
 */
const LOCATION_QUESTIONS = ['Q2', 'Q3'];
const LOCATION_COLORS: Record<string, string> = {
	housed: '#000000',
	sheltered: '#1d4ed8',
	unsheltered: '#b91c1c'
};
const locationGroup = (index: number, value: unknown) => {
	if (value === 'Declined' || value === "Don't know") return null;
	if (index <= 2) return 'housed'; // own home, relative/friend, stranger
	if (index <= 11) return 'sheltered'; // Emergency shelter ... Assisted living
	return 'unsheltered'; // Street, sidewalk, or alley ... RV or camper
};
const escapeHtml = (text: string) =>
	text.replace(
		/[&<>"']/g,
		ch =>
			({
				'&': '&amp;',
				'<': '&lt;',
				'>': '&gt;',
				'"': '&quot;',
				"'": '&#39;'
			})[ch] as string
	);

export const attachLocationChoiceColors = (survey: Model) => {
	survey.onTextMarkdown.add((_sender, options) => {
		const question = options.element as QuestionSelectBase | undefined;
		if (!question || !LOCATION_QUESTIONS.includes(question.name)) return;
		const choices = question.choices ?? [];
		const index = choices.findIndex(c => c.text === options.text);
		if (index === -1) return;
		const group = locationGroup(index, choices[index].value);
		if (!group) return;
		options.html = `<span style="color: ${LOCATION_COLORS[group]};">${escapeHtml(options.text)}</span>`;
	});
};

/**
 * In a radio group that can be cleared (such as Declined / Don't know under a
 * count), clicking the selected option again unselects it. Surveyors expect
 * this, and the small Clear link is easy to miss. Clearing also empties any
 * value filled in automatically from that choice (see resetValueIf).
 */
export const attachRadioDeselect = (survey: Model) => {
	survey.onAfterRenderQuestion.add((_sender, options) => {
		const question = options.question;
		if (question.getType() !== 'radiogroup') return;
		if (
			!(question as QuestionSelectBase & { allowClear?: boolean })
				.allowClear
		)
			return;
		const el = options.htmlElement as HTMLElement & {
			ycDeselect?: boolean;
		};
		if (el.ycDeselect) return;
		el.ycDeselect = true;
		let before: unknown;
		el.addEventListener(
			'pointerdown',
			() => {
				before = question.value;
			},
			true
		);
		el.addEventListener(
			'click',
			event => {
				const target = event.target as HTMLElement;
				const input =
					target
						.closest('label')
						?.querySelector('input[type=radio]') ??
					(target.matches('input[type=radio]') ? target : null);
				if (!(input instanceof HTMLInputElement) || question.isReadOnly)
					return;
				if (before != null && String(before) === input.value) {
					event.preventDefault();
					question.clearValue();
					before = undefined;
				}
			},
			true
		);
	});
};

/**
 * The "have you lived in a car / van / RV / tent / makeshift shelter" items
 * (questions 14 & 15) are each one tick box. SurveyJS saves a tick box as a list,
 * so a ticked item came out of the data as Q21_Car[0]. Save the single answer
 * itself ("Yes", or nothing when unticked) so each item is one plain column.
 * The tick box on screen is unchanged; it still shows ticked for "Yes".
 */
export const SINGLE_TICK_BOXES = [
	'Q21_Car',
	'Q21_Van',
	'Q21_RV',
	'Q21_Tent',
	'Q21_MSh'
];

export const attachSingleTickBoxes = (survey: Model) => {
	survey.onValueChanging.add((_sender, options) => {
		if (!SINGLE_TICK_BOXES.includes(options.name)) return;
		if (Array.isArray(options.value))
			options.value = options.value.length ? options.value[0] : undefined;
	});
};

// Helper function to initialize survey with or without existing data
export const initializeSurvey = (
	surveyByRefCode: SurveyDocument | null,
	surveyByObjectId: SurveyDocument | null,
	parentSurvey: SurveyDocument | null,
	isEditMode: boolean = false,
	editMode: string | null = null
) => {
	// Clone the survey JSON to avoid mutating the original
	const surveyJson = JSON.parse(JSON.stringify(surveyJsonData));

	if (isEditMode) {
		let pageNames: string[] = [];
		let title = 'Homelessness Experience Survey (Edit Mode)';

		// Determine which pages to show based on edit mode
		if (editMode === 'details') {
			// Edit Survey Details
			title = 'Edit Survey Details';
			pageNames = [
				'volunteer-pre-screen',
				'age_check',
				'consent',
				'survey-validation'
			];
		} else if (editMode === 'giftcard') {
			// Edit Gift Card Information
			title = 'Edit Gift Card Information';
			pageNames = ['giftCards', 'giftCards2'];
		} else if (editMode === 'feedback') {
			// Leave Feedback
			title = 'Leave Feedback';
			pageNames = ['end_page'];
		} else {
			// Default: all edit pages
			pageNames = [
				'volunteer-pre-screen',
				'age_check',
				'consent',
				'survey-validation',
				'giftCards',
				'giftCards2',
				'end_page'
			];
		}

		surveyJson.title = title;
		surveyJson.pages = surveyJson.pages.filter((page: any) =>
			pageNames.includes(page.name)
		);

		// Remove any early stop triggers to allow full editing of survey
		// Without this, the survey will stop early if consent is revoked, not allowing any edits to consecutive pages
		if (surveyJson.triggers) {
			delete surveyJson.triggers;
		}
		// The End Page is skipped for respondents who don't qualify, but volunteers
		// can still leave notes on any survey from edit mode.
		for (const page of surveyJson.pages) {
			if (page.name === 'end_page') delete page.visibleIf;
			// pages hidden only because consent was declined stay editable
			if (page.visibleIf === '{consent_declined} <> true')
				delete page.visibleIf;
		}
	}

	const survey = new Model(surveyJson);
	// drives the test-only warning page at the start of the survey
	survey.setVariable('is_test_environment', isTestEnvironment());

	// Apply custom theme
	survey.applyTheme(themeJson);

	attachLanguageHandler(survey);
	attachLocationChoiceColors(survey);
	attachRadioDeselect(survey);
	attachSingleTickBoxes(survey);
	// Retired hub sites are not offered, except one a survey already has.
	survey.onChoicesLoaded.add((_sender, options) => {
		if (options.question.name !== 'location') return;
		const current = options.question.value;
		options.choices = options.choices.filter(choice => {
			const original = (
				choice as { originalItem?: { retired?: boolean } }
			).originalItem;
			return !original?.retired || choice.value === current;
		});
	});

	// Populate with existing data from objectId if found
	if (surveyByObjectId) {
		survey.data = surveyByObjectId.responses;
		applySurveyLanguage(survey);
		updateReferralEligible(survey);
		if (!isEditMode) restoreLastPage(survey);
		return {
			survey,
			existingData: {
				surveyData: surveyByObjectId,
				objectId: surveyByObjectId._id,
				parentSurveyCode: surveyByObjectId.parentSurveyCode
			}
		};
	}
	// Populate with existing data from coupon code if found
	else if (surveyByRefCode) {
		survey.data = surveyByRefCode.responses;
		applySurveyLanguage(survey);
		updateReferralEligible(survey);
		if (!isEditMode) restoreLastPage(survey);
		return {
			survey,
			existingData: {
				surveyData: surveyByRefCode,
				objectId: surveyByRefCode._id,
				parentSurveyCode: parentSurvey?.surveyCode
			}
		};
	}

	// No existing data found, return blank new survey

	survey.data = {};
	updateReferralEligible(survey);
	return { survey, existingData: null };
};
