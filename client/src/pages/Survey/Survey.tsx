import { useEffect, useRef } from 'react';

import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Model } from 'survey-core';
import { Survey as SurveyComponent } from 'survey-react-ui';

import 'survey-core/survey-core.min.css';

import { SYSTEM_SURVEY_CODE } from '@/constants';
import { useAuthContext } from '@/contexts';
import { useAbility, useApi } from '@/hooks';
import { ACTIONS, SUBJECTS } from '@/permissions/constants';
import { useSurveyStore } from '@/stores';
import { isReferralEligible } from '@/utils/referralEligibility';
import { useGeolocated } from 'react-geolocated';
import toast from 'react-hot-toast';

import { SurveyDocument } from '@/types/Survey';

import EndSurveyEarly, {
	END_EARLY_TARGET_PAGES,
	ENDED_EARLY_KEY,
	ENDED_EARLY_PAGE_KEY
} from './components/EndSurveyEarly';
import SurveyPageNav from './components/SurveyPageNav';
import {
	attachLanguageHandler,
	initializeSurvey,
	LAST_PAGE_KEY,
	recordSkippedAnswers
} from './utils/surveyUtils';

// Closing page for respondents who don't qualify for the survey.
const DOES_NOT_QUALIFY_PAGE = 'outro_ineligible';

// This component is responsible for rendering the survey and handling its logic
// It uses the SurveyJS library to create and manage the survey
// It also handles coupon code validation and geolocation
// It uses React Router for navigation and URL parameter handling
// It uses Zustand (with persist) & localstorage to manage and persist data across sessions
// It uses the useEffect hook to manage side effects, such as fetching data and updating state
// It uses the useGeolocated hook to get the user's geolocation
const Survey = () => {
	const { surveyService, seedService } = useApi();
	const [searchParams] = useSearchParams();
	const surveyCodeInUrl = searchParams.get('ref');
	const editMode = searchParams.get('mode'); // 'details', 'giftcard', or 'feedback'
	const { id: surveyObjectIdInUrl } = useParams();
	const isEditMode = window.location.pathname.includes('/edit');

	const navigate = useNavigate();
	const surveyRef = useRef<Model | null>(null);
	const isInitialized = useRef(false);
	const ability = useAbility();

	const { userObjectId, userRole, lastestLocationObjectId } =
		useAuthContext();

	// Add a ref to store the original full survey data in edit mode
	const originalSurveyData = useRef<any>(null);

	// Conditionally fetch survey by coupon code (only when surveyCodeInUrl exists)
	const { data: surveyByRefCode, isLoading: surveyByRefLoading } =
		surveyCodeInUrl
			? surveyService.useSurveyBySurveyCode(surveyCodeInUrl)
			: {};

	// If surveyCodeInUrl exists, it should be conntected to EITHER a parent survey or a seed. Check for both.
	// Conditionally fetch parent survey (only when surveyCodeInUrl exists)
	const { data: parentSurvey, isLoading: parentLoading } = surveyCodeInUrl
		? surveyService.useParentOfSurveyCode(surveyCodeInUrl)
		: {};

	// Conditionally fetch seed (only when surveyCodeInUrl exists)
	// const { data: seed, isLoading: seedLoading } = surveyCodeInUrl
	// 	? seedService.useSeedBySurveyCode(surveyCodeInUrl)
	// 	: {};

	// Conditionally fetch survey by object id (only when surveyObjectIdInUrl exists)
	const { data: surveyByObjectId, isLoading: surveyByObjectIdLoading } =
		surveyObjectIdInUrl ? surveyService.useSurvey(surveyObjectIdInUrl) : {};

	// Store methods
	const {
		getObjectId,
		setObjectId,
		setSurveyCode,
		getParentSurveyCode,
		setParentSurveyCode,
		setSurveyData,
		setChildSurveyCodes
	} = useSurveyStore();

	const { coords } = useGeolocated({
		positionOptions: { enableHighAccuracy: false },
		userDecisionTimeout: 5000
	});

	const attachSurveyEventHandlers = (survey: Model | null) => {
		if (!survey) return;

		// Clear any existing handlers to prevent duplicates
		survey.onCurrentPageChanged.clear();
		survey.onCurrentPageChanging.clear();
		survey.onValueChanged.clear();
		survey.onComplete.clear();
		// Clearing onValueChanged also drops the language switch set up when the
		// survey was built, which left every question in English after picking
		// Spanish. Put it back.
		attachLanguageHandler(survey);

		const pushHistoryState = (pageNo: number) => {
			const currentState = window.history.state;
			if (!currentState || currentState.pageNo !== pageNo) {
				window.history.pushState(
					{ pageNo },
					'',
					window.location.pathname + window.location.search
				);
			}
		};

		const getSurveyData = (data: any) => {
			// In edit mode, merge with original data to preserve all fields
			const responses =
				isEditMode && originalSurveyData.current
					? { ...originalSurveyData.current, ...data }
					: (data ?? {});

			return {
				responses,
				parentSurveyCode: getParentSurveyCode() ?? null,
				coords: coords ?? { latitude: 0, longitude: 0 },
				objectId: getObjectId() ?? null
			};
		};

		// Progress-bar navigation is visited-based: a volunteer may click back to
		// any page they have already been to, but cannot jump ahead. Jumping ahead
		// would bypass the required-field validation that the Next button enforces
		// (e.g. skipping consent), so this closes that hole as well as matching the
		// expected wizard behaviour.
		const visitedPages = new Set<number>();
		{
			const data = survey.data ?? {};
			survey.visiblePages.forEach((page, i) => {
				if (i <= survey.currentPageNo) visitedPages.add(i);
				const answered = page
					.getQuestions(true)
					.some(
						q =>
							data[q.name] !== undefined &&
							data[q.name] !== null &&
							data[q.name] !== ''
					);
				if (answered) visitedPages.add(i);
			});
		}

		survey.onCurrentPageChanging.add((sender, options) => {
			const target = sender.visiblePages.indexOf(options.newCurrentPage);
			const current = sender.currentPageNo;

			// No going back from the "does not qualify" page (Previous, the page
			// list or the browser's back button), so answers can't be changed to
			// make the respondent qualify.
			if (
				options.oldCurrentPage?.name === DOES_NOT_QUALIFY_PAGE &&
				target < current
			) {
				options.allow = false;
				return;
			}

			// moving on from this page: validation has already passed, so anything
			// still empty was genuinely skipped
			if (target > current)
				recordSkippedAnswers(sender, options.oldCurrentPage);

			// always allow going backwards
			if (target <= current) return;

			// "End survey early" jumps straight to the closing pages, skipping the
			// questions in between (it is recorded before the jump)
			if (
				sender.getValue(ENDED_EARLY_KEY) === true &&
				sender.getValue(ENDED_EARLY_PAGE_KEY) ===
					options.oldCurrentPage?.name &&
				END_EARLY_TARGET_PAGES.includes(
					options.newCurrentPage?.name ?? ''
				)
			)
				return;

			// Moving forward by any route - Next, the page list or the browser's
			// forward button - must not skip this page's required answers (for
			// example "Other (describe)" left empty after going back to change an
			// answer). Next has already validated, so this only catches the others.
			if (sender.currentPage?.hasErrors(true, true)) {
				options.allow = false;
				toast(
					'Please answer the required questions on this page first.'
				);
				return;
			}

			// the normal one-page-forward step
			if (target === current + 1) return;

			// allow forward navigation only to somewhere already visited
			if (!visitedPages.has(target)) {
				options.allow = false;
				toast('Please complete the earlier pages first.');
			}
		});

		const updatePrevButton = (sender: Model) => {
			sender.showPrevButton =
				sender.currentPage?.name !== DOES_NOT_QUALIFY_PAGE;
		};
		updatePrevButton(survey);
		survey.onCurrentPageChanged.add(sender => {
			updatePrevButton(sender);
			visitedPages.add(sender.currentPageNo);
			if (!isEditMode && sender.currentPage?.name) {
				sender.setValue(LAST_PAGE_KEY, sender.currentPage.name);
			}
		});

		// Autosave is shared by page changes and individual answers. A single
		// in-flight guard prevents the very first save racing with itself and
		// creating duplicate survey records, since only the first call may create.
		let saveInFlight = false;
		let saveQueued = false;
		// Set once the survey is completed. After that no autosave may run: a late
		// one would overwrite the stored survey and wipe the coupon codes that the
		// coupon page shows.
		let surveyFinished = false;

		const persist = async (sender: Model, force = false) => {
			if (surveyFinished && !force) return;
			if (saveInFlight) {
				saveQueued = true;
				return;
			}
			saveInFlight = true;

			const surveyData = {
				...getSurveyData(sender.data),
				completed: false
			};
			setSurveyData(surveyData);

			try {
				let result = null;
				if (getObjectId() === null) {
					const req: any = {
						createdByUserObjectId: userObjectId,
						locationObjectId:
							surveyData.responses.location ??
							lastestLocationObjectId,
						responses: surveyData.responses
					};
					// Add survey code to request if it exists
					if (surveyCodeInUrl) {
						req.surveyCode = surveyCodeInUrl;
					} else {
						// Generate a new fallback seed to link to the survey
						const seed = await seedService.createSeed({
							locationObjectId: surveyData.responses.location,
							isFallback: true
						});
						// Set the survey code as the fallback seed code
						// Set the parent survey code as the system survey code seed
						req.surveyCode = seed?.surveyCode as string;
						req.parentSurveyCode = SYSTEM_SURVEY_CODE;
					}
					result = await surveyService.createSurvey(req);
				} else {
					result = await surveyService.updateSurvey(getObjectId()!, {
						responses: surveyData.responses // Now includes merged data
					});
				}
				if (result) {
					setObjectId(result._id);
					setParentSurveyCode(result.parentSurveyCode);
					setSurveyCode(result.surveyCode);
				}
			} catch (error) {
				// TODO: handle error (e.g., show notification as toast messages)
				console.error('Autosave failed:', error);
			} finally {
				saveInFlight = false;
				if (saveQueued) {
					saveQueued = false;
					if (!surveyFinished) void persist(sender);
				}
			}
		};

		survey.onCurrentPageChanged.add(async sender => {
			pushHistoryState(sender.currentPageNo);
			await persist(sender);
		});

		// Save every answer as it is entered, not just on page turns, so nothing is
		// lost if the tablet sleeps or the browser is closed mid-page. Debounced so
		// typing in a text field does not fire a request per keystroke.
		let valueDebounce: ReturnType<typeof setTimeout> | null = null;
		survey.onValueChanged.add(sender => {
			if (surveyFinished) return;
			if (valueDebounce) clearTimeout(valueDebounce);
			valueDebounce = setTimeout(() => void persist(sender), 800);
		});

		survey.onComplete.add(async sender => {
			// Stop autosaving first: an answer typed just before Complete (such as
			// the gift card number) leaves a delayed autosave pending, and if it ran
			// after this point the coupon page would lose its codes.
			surveyFinished = true;
			if (valueDebounce) {
				clearTimeout(valueDebounce);
				valueDebounce = null;
			}
			// A survey can complete before any autosave has finished — most notably
			// the under-18 path, where answering "No" fires the complete trigger
			// while the create request from the page change may still be in flight.
			// Without this the record would never be written and we would lose the
			// fact that a survey was started at all.
			if (saveInFlight) {
				for (let i = 0; i < 50 && saveInFlight; i++) {
					await new Promise(r => setTimeout(r, 100));
				}
			}
			if (getObjectId() === null) {
				await persist(sender, true);
			}

			const surveyData = {
				...getSurveyData(sender.data), // Merging happens here too
				completed: true
			};
			setSurveyData(surveyData);

			if (getObjectId() === null) {
				console.error('Cannot complete survey: no record was created');
				return;
			}

			try {
				const result = await surveyService.updateSurvey(
					getObjectId() as string,
					{
						responses: surveyData.responses,
						isCompleted: true
					}
				);

				if (isEditMode) {
					// TODO: handle revoking consent edits
					navigate(`/survey/${getObjectId()}`);
					return;
				}

				// Always land on the coupon-code page: it carries the Print and
				// Return to Home buttons, so a survey with no codes to print must
				// not leave the interviewer stranded on the finished survey.
				if (result) {
					// Declined consent or a repeat respondent: the survey is saved, but
					// no coupons are handed out.
					if (!isReferralEligible(surveyData.responses)) {
						setChildSurveyCodes([]);
						// Respondents who don't qualify for the survey at all (declined
						// consent, or the "does not qualify" outro) get a wording of their
						// own; others only miss out on coupons.
						const responses = surveyData.responses ?? {};
						const doesNotQualify =
							responses.consent_given === 'No' ||
							responses.consent_participate === 'No' ||
							sender.getVariable('yc_not_qualified') === true;
						navigate('/ineligible', { state: { doesNotQualify } });
						return;
					}
					setChildSurveyCodes(result.childSurveyCodes ?? []);
					navigate('/qrcode');
					return;
				}

				toast.error(
					'The survey was completed but could not be saved. Check the connection and try again.'
				);
			} catch (error) {
				console.error('Error saving survey:', error);
				toast.error(
					'The survey was completed but could not be saved. Check the connection and try again.'
				);
			}
		});
	};

	// Check if all required data is loaded
	const isDataReady =
		(!surveyCodeInUrl || !surveyByRefLoading) &&
		!parentLoading &&
		!surveyByObjectIdLoading;

	// Single, clean useEffect for survey initialization
	useEffect(() => {
		// Prevent re-initialization if already done
		if (isInitialized.current) return;

		// Wait for all data to be ready
		if (!isDataReady) return;

		// The UI should try to never actually reach this point, because surveys get filtered in SurveyEntryDashboard based on permissions.
		if (surveyByObjectId) {
			if (
				userObjectId &&
				(userRole === 'VOLUNTEER' || userRole === 'MANAGER') &&
				surveyByObjectId.createdByUserObjectId !== userObjectId
			) {
				toast.error(
					'You do not have permission to continue this survey because you are not the creator.'
				);
				navigate('/survey-entries');
				//window.location.reload(); // Forces a full page reload to reset state
				return;
			}
		}

		if (
			!surveyCodeInUrl &&
			!ability.can(
				ACTIONS.CUSTOM.CREATE_WITHOUT_REFERRAL,
				SUBJECTS.SURVEY
			)
		) {
			toast.error(
				'You do not have permission to create a survey without a coupon code.'
			);
			navigate('/apply-referral');
			return;
		}

		// Initialize the survey
		const { survey, existingData } = initializeSurvey(
			surveyByRefCode as SurveyDocument | null,
			surveyByObjectId as SurveyDocument | null,
			parentSurvey as SurveyDocument | null,
			isEditMode,
			editMode as string | null
		);
		surveyRef.current = survey;

		// Store original full survey data in edit mode
		if (isEditMode && surveyByObjectId) {
			originalSurveyData.current = { ...surveyByObjectId.responses };
		}

		// Set survey data in store
		if (existingData) {
			setSurveyData(existingData.surveyData);
			setObjectId(existingData.objectId);
			setParentSurveyCode(existingData.parentSurveyCode as string);
		} else {
			setSurveyData(survey.data);
			setParentSurveyCode(parentSurvey?.surveyCode as string);
		}

		// Attach event handlers
		attachSurveyEventHandlers(survey);

		// Mark as initialized
		isInitialized.current = true;
	}, [
		isDataReady,
		surveyCodeInUrl,
		surveyByRefCode,
		surveyByObjectId,
		parentSurvey,
		ability
	]);

	// Handle browser back/forward for survey pages
	useEffect(() => {
		const handlePopState = (event: { state: { pageNo: any } }) => {
			const survey = surveyRef.current;
			if (!survey) return;

			// In edit mode, navigate to survey entries on back button
			if (isEditMode) {
				navigate('/survey-entries');
				return;
			}

			const currentPageNo = survey.currentPageNo;
			const targetPageNo = event.state?.pageNo;
			if (typeof targetPageNo !== 'number') return;
			if (targetPageNo < currentPageNo) survey.prevPage();
			else if (targetPageNo > currentPageNo) survey.nextPage();
		};
		window.addEventListener('popstate', handlePopState);
		return () => window.removeEventListener('popstate', handlePopState);
	}, [isEditMode, navigate]);

	// Loading state (need to fetch all data)
	const isLoading =
		(surveyCodeInUrl && surveyByRefLoading) ||
		parentLoading ||
		// seedLoading ||
		surveyByObjectIdLoading;

	if (isLoading) return <p>Loading survey...</p>;
	if (!surveyRef.current) return <p>Survey not found.</p>;

	return (
		<>
			<div style={{ padding: '20px' }}>
				{surveyRef.current && (
					<>
						<SurveyPageNav survey={surveyRef.current} />
						{!isEditMode && (
							<EndSurveyEarly survey={surveyRef.current} />
						)}
						<SurveyComponent model={surveyRef.current} />
					</>
				)}
			</div>
		</>
	);
};

export default Survey;
