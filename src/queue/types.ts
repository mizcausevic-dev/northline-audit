export interface CrawlQueue {
  publish(crawlRunId: string): Promise<string | null>;
}

export const CRAWL_QUEUE = "crawl.execute";
