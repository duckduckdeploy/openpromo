export interface MapsSearchParams {
  /** "crumb & co bakery austin". */
  query: string;
  /** Places to return, 1–20. Default 10. */
  limit?: number;
  /** BCP-47 language code. Default `"en"`. */
  language?: string;
}

/** The fields we use; the response has many more. */
export interface MapsPlace {
  id: string;
  name: string;
  address?: string;
  website?: string;
  googleMapsUrl?: string;
  rating?: number;
  userRatingCount?: number;
  [key: string]: unknown;
}

export interface MapsSearchData {
  query: string;
  totalResults: number;
  results: MapsPlace[];
  nextPageToken?: string;
}

export interface MapsReviewsParams {
  place_id: string;
  /** Default `"relevant"`. */
  sort_by?: 'relevant' | 'newest' | 'highest_rating' | 'lowest_rating';
  /** How many to fetch: 10–150, rounded to the nearest 10. Default 50. */
  depth?: number;
  /** Two-letter language code. Default `"en"`. */
  language?: string;
}

export interface MapsReview {
  reviewId: string;
  rating: number;
  text?: string | null;
  author?: string;
  /** "2026-07-23 15:55:22 +00:00". */
  timestamp?: string;
  reviewUrl?: string;
  [key: string]: unknown;
}

export interface MapsReviewsData {
  placeId: string;
  name?: string;
  rating?: number;
  totalReviews?: number;
  reviewCount?: number;
  reviews: MapsReview[];
}
