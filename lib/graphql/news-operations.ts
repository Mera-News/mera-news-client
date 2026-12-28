// Where each GraphQL operation the client sends may go. A host that sends news to a server other than
// Mera's (a person's own news server, or a pod passing news through) forwards only NEWS operations.
// ACCOUNT and MERA_SERVICE operations always go to Mera and never to a news server: an account call
// carries the person's identity, and a Mera service (fact checks) is not something a news server offers.
// Every operation in the client's documents is in exactly one list; a test scans the documents.

export const NEWS_OPERATION_NAMES: readonly string[] = [
  'AllCountries',
  'ClusterMembershipsForArticles',
  'GetArticleById',
  'GetArticleIdsForPersona',
  'GetArticleIdsForPersonaForLanguage',
  'GetArticlesForCountry',
  'GetArticlesForCountryOrdered',
  'GetArticlesForPlace',
  'GetArticlesForPublisher',
  'GetArticlesForPublisherNoOrder',
  'GetArticlesForRegion',
  'GetArticlesForStories',
  'GetArticlesForStoriesLegacy',
  'GetArticlesForStoriesScored',
  'GetArticlesForTopicsByIds',
  'GetArticlesForTopicsByIdsLegacy',
  'GetArticlesForTopicsByIdsScored',
  'GetCanonicalTopics',
  'GetHeadlineTitles',
  'GetNewsClusterForArticle',
  'GetRecentArticleCount',
  'GetRelatedArticlesPage',
  'GetRelatedArticlesPageFiltered',
  'GetRelatedArticlesPageLegacy',
  'GetTopHeadlinesForCountry',
  'GetTopHeadlinesForCountryWindowed',
  'GetWorldHeadlines',
  'GetWorldHeadlinesCounted',
  'GetWorldHeadlinesForLanguage',
  'GetWorldHeadlinesForPublications',
  'GetWorldHeadlinesForReader',
  'NewsServerStatus',
  'PlaceSearch',
  'PublicationDisplayNames',
  'PublicationSourcesForNewsPublisher',
  'SearchNews',
  'SearchNewsPage',
  'TrendingThisYear',
];

/**
 * News operations Mera's own server answers but the public news server does not, with why. A host
 * that checks news documents against the public news schema file checks these against Mera's schema instead.
 * The client's test fails when one of them starts to validate publicly, so this list cannot rot.
 */
export const NEWS_OPERATIONS_NOT_PUBLIC: Readonly<Record<string, string>> = {
  GetArticlesForRegion: 'the pinned public server still needs a town',
  GetWorldHeadlinesForPublications: 'private to Mera',
  PublicationDisplayNames: 'private to Mera',
  PublicationReadingCriteria: 'private to Mera',
  TrendingThisYear: 'private to Mera',
};

/** News operations whose documents live in the app, not here. The app's own test checks them; a
 *  server that passes news through allows them with the list above. */
export const HOST_NEWS_OPERATION_NAMES: readonly string[] = ['GetNewsPublishers', 'PublicationProfile', 'PublicationProfileLegacy', 'PublicationReadingCriteria', 'SearchPublishers'];

export const ACCOUNT_OPERATION_NAMES: readonly string[] = [
  'ActiveFeedbackRequests',
  'AdvanceOnboardingStage',
  'DeleteExpoPushToken',
  'FeedbackTree',
  'GetReadingPlans',
  'GetUserPersona',
  'IssueLlmWarning',
  'RequestUnblock',
  'SubmitFeedbackResponse',
  'UnblockRequestStatus',
  'UpdateExpoPushToken',
  'UpdateNotificationWindow',
  'UpdateNotificationsEnabled',
  'UpdateProcessingMode',
  'UpdateUserConfig',
];

export const MERA_SERVICE_OPERATION_NAMES: readonly string[] = [
  'GetCachedFactCheck',
  'GetCachedFactCheckLegacy',
  'GetCachedFactCheckSourced',
  'GetFactCheck',
  'GetFactCheckLegacy',
  'GetFactCheckSourced',
  'RecheckFactCheckSourced',
  'RequestFactCheckAgain',
  'RequestFactCheckAgainSourced',
];

const NEWS = new Set([...NEWS_OPERATION_NAMES, ...HOST_NEWS_OPERATION_NAMES]);

/** True only for an operation a news server may be sent. Unknown names are not news. */
export const isNewsOperation = (operationName: string | null | undefined): boolean => !!operationName && NEWS.has(operationName);
