/**
 * The resource map a Kobo asks for at start-up. When the store proxy is on, the store's own
 * map is used and only our entries are replaced; this smaller map is the fallback when the
 * store is off or can't be reached. Entries left out make the Kobo hide that store feature.
 */
export function storeBase() {
  return (process.env.KOBO_STORE_URL ?? 'https://storeapi.kobo.com').replace(/\/+$/, '')
}

export function fallbackResources(): Record<string, unknown> {
  const s = storeBase()
  const api = (p: string) => `${s}/v1/${p}`
  return {
    account_page: 'https://www.kobo.com/account/settings',
    add_entitlement: api('library/{RevisionIds}'),
    affiliaterequest: api('affiliate'),
    assets: api('assets'),
    book: api('products/books/{ProductId}'),
    categories: api('categories'),
    configuration_data: api('configuration'),
    content_access_book: api('products/books/{ProductId}/access'),
    daily_deal: api('products/dailydeal'),
    deals: api('deals'),
    delete_entitlement: api('library/{Ids}'),
    delete_tag: api('library/tags/{TagId}'),
    delete_tag_items: api('library/tags/{TagId}/items/delete'),
    device_auth: api('auth/device'),
    device_refresh: api('auth/refresh'),
    dictionary_host: 'https://ereaderfiles.kobo.com',
    exchange_auth: api('auth/exchange'),
    featured_list: api('products/featured/{FeaturedListId}'),
    featured_lists: api('products/featured'),
    get_download_keys: api('library/downloadkeys'),
    get_download_link: api('library/downloadlink'),
    get_tests_request: api('analytics/gettests'),
    image_host: '//cdn.kobo.com/book-images/',
    image_url_quality_template: 'https://cdn.kobo.com/book-images/{ImageId}/{Width}/{Height}/{Quality}/{IsGreyscale}/image.jpg',
    image_url_template: 'https://cdn.kobo.com/book-images/{ImageId}/{Width}/{Height}/false/image.jpg',
    kobo_audiobooks_enabled: 'False',
    kobo_display_price: 'False',
    kobo_nativeborrow_enabled: 'False',
    kobo_onestorelibrary_enabled: 'False',
    kobo_redeem_enabled: 'False',
    kobo_shelfie_enabled: 'False',
    kobo_subscriptions_enabled: 'False',
    kobo_superpoints_enabled: 'False',
    kobo_wishlist_enabled: 'False',
    library_book: api('user/library/books/{LibraryItemId}'),
    library_items: api('user/library'),
    library_metadata: api('library/{Ids}/metadata'),
    library_prices: api('user/library/previews/prices'),
    library_search: api('library/search'),
    library_sync: api('library/sync'),
    post_analytics_event: api('analytics/event'),
    product_nextread: api('products/{ProductIds}/nextread'),
    product_prices: api('products/{ProductIds}/prices'),
    product_recommendations: api('products/{ProductId}/recommendations'),
    product_reviews: api('products/{ProductIds}/reviews'),
    products: api('products'),
    reading_services_host: 'https://readingservices.kobo.com',
    reading_state: api('library/{Ids}/state'),
    rename_tag: api('library/tags/{TagId}'),
    tag_items: api('library/tags/{TagId}/Items'),
    tags: api('library/tags'),
    use_one_store: 'True',
    user_loyalty_benefits: api('user/loyalty/benefits'),
    user_platform: api('user/platform'),
    user_profile: api('user/profile'),
    user_ratings: api('user/ratings'),
    user_recommendations: api('user/recommendations'),
    user_reviews: api('user/reviews'),
    user_wishlist: api('user/wishlist')
  }
}
