import type { CodeReview, CodeReviewLookup } from "../../shared/models";
import type { SourceControlService } from "../source-control/source-control-provider";

/** A repository on a code host, as a remote's address names it. */
export interface ReviewRepository {
  host: string;
  owner: string;
  name: string;
}

/** A review a host listed for a branch, with what's needed to tell whether it belongs to this checkout. */
export interface ReviewCandidate extends CodeReview {
  /** Who owns the repository the review's branch lives in; missing when that repository is gone. */
  headOwner?: string;
  /** The last commit on the review's branch. */
  headCommit?: string;
}

/**
 * The host couldn't be asked: its CLI is missing or signed out, it is unreachable, or it is rate-limiting. Nothing is
 * asked of the same host (or, with `repository` scope, the same repository) again before `retryAt`.
 */
export class ReviewUnavailable extends Error {
  constructor(message: string, readonly retryAt: number, readonly scope: "host" | "repository" = "host") {
    super(message);
  }
}

/** A code host's reviews (pull requests, merge requests), behind the one question the workbench asks of them. */
export interface ReviewProvider {
  id: string;
  label: string;
  /** The repository on this host that a remote's address names, or undefined when it names none this provider can ask. */
  repository: (url: string) => ReviewRepository | undefined;
  /**
   * Recent reviews of every state whose branch is named `branch`, from any owner. Throws `ReviewUnavailable` when the
   * host can't be asked.
   */
  forBranch: (repository: ReviewRepository, branch: string) => Promise<ReviewCandidate[]>;
}

/** How long a host's answer about one branch is reused before asking again. */
const ANSWER_MS = 60_000;
/** Even an explicit refresh reuses an answer this fresh. */
const REFRESH_MS = 5_000;

const isOpen = (review: CodeReview) => review.state === "open" || review.state === "draft";
const same = (a: string | undefined, b: string | undefined) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
const strip = ({ provider, number, title, state, url }: ReviewCandidate): CodeReview => ({ provider, number, title, state, url });

/**
 * Finds the review for a checkout's branch. Hosts are asked at most once a minute per branch, concurrent questions
 * share one answer, and a host that can't be asked is left alone until it can.
 */
export class ReviewService {
  private readonly answers = new Map<string, { at: number; value: Promise<ReviewCandidate[]> }>();
  private readonly blocked = new Map<string, number>();

  constructor(private readonly providers: ReviewProvider[], private readonly sourceControl: SourceControlService) {}

  async forCheckout(root: string, refresh = false): Promise<CodeReviewLookup> {
    const head = await this.sourceControl.head(root).catch(() => undefined);
    // A detached checkout has no branch to ask about; asking with an empty one would match an unrelated review.
    if (!head?.branch || !head.commit) return { known: Boolean(head) };
    const remotes = await this.sourceControl.remotes(root).catch(() => []);
    const located = this.locate(remotes, head.upstream?.remote);
    if (!located) return { known: false };
    const { provider, base, headOwner } = located;
    const branch = head.upstream?.branch ?? head.branch;

    let candidates: ReviewCandidate[];
    try {
      candidates = await this.ask(provider, base, branch, refresh);
    } catch (error) {
      if (!(error instanceof ReviewUnavailable)) console.warn("Pull request lookup failed:", String(error));
      return { known: false };
    }

    // Only reviews from this checkout's own repository: a fork's branch of the same name is someone else's work.
    const mine = candidates.filter((candidate) => same(candidate.headOwner, headOwner)).sort((a, b) => b.number - a.number);
    const open = mine.find(isOpen);
    if (open) return { known: true, review: strip(open) };
    // A finished review belongs here only while this checkout is still on (or behind) its last commit. A branch name
    // reused later, or new work after a merge, isn't that review.
    if (await this.isDefaultBranch(root, head.branch)) return { known: true };
    for (const candidate of mine) {
      if (!candidate.headCommit) continue;
      if (candidate.headCommit === head.commit || await this.sourceControl.isAncestor(root, head.commit, candidate.headCommit)) return { known: true, review: strip(candidate) };
    }
    return { known: true };
  }

  /** Which provider and repository to ask, and whose branch to look for: reviews are opened on `upstream` from a fork. */
  private locate(remotes: { name: string; url: string }[], tracked: string | undefined) {
    for (const provider of this.providers) {
      const repositories = new Map<string, ReviewRepository>();
      for (const remote of remotes) {
        const repository = provider.repository(remote.url);
        if (repository) repositories.set(remote.name, repository);
      }
      if (!repositories.size) continue;
      const pushed = (tracked && repositories.get(tracked)) || repositories.get("origin") || [...repositories.values()][0];
      const base = repositories.get("upstream") ?? pushed;
      return { provider, base, headOwner: pushed.owner };
    }
    return undefined;
  }

  private async ask(provider: ReviewProvider, repository: ReviewRepository, branch: string, refresh: boolean): Promise<ReviewCandidate[]> {
    const hostKey = `${provider.id}:${repository.host}`;
    const repositoryKey = `${hostKey}/${repository.owner}/${repository.name}`.toLowerCase();
    const now = Date.now();
    for (const key of [hostKey, repositoryKey]) {
      const until = this.blocked.get(key) ?? 0;
      if (until > now) throw new ReviewUnavailable("Not asking yet.", until);
    }
    const answerKey = `${repositoryKey}#${branch}`;
    const cached = this.answers.get(answerKey);
    if (cached && now - cached.at < (refresh ? REFRESH_MS : ANSWER_MS)) return cached.value;
    for (const [key, answer] of this.answers) if (now - answer.at > ANSWER_MS) this.answers.delete(key);
    const value = provider.forBranch(repository, branch);
    this.answers.set(answerKey, { at: now, value });
    try {
      return await value;
    } catch (error) {
      this.answers.delete(answerKey);
      if (error instanceof ReviewUnavailable) this.blocked.set(error.scope === "host" ? hostKey : repositoryKey, error.retryAt);
      throw error;
    }
  }

  private async isDefaultBranch(root: string, branch: string): Promise<boolean> {
    const defaultRef = (await this.sourceControl.baseBranches(root).catch(() => undefined))?.defaultRef;
    if (!defaultRef) return false;
    // A remote's default, or a local main or master when there is no remote. Without either, the base picker falls
    // back to the current branch, which says nothing about which branch is the default.
    const remote = /^refs\/remotes\/[^/]+\/(.+)$/.exec(defaultRef)?.[1];
    const local = /^refs\/heads\/(main|master)$/.exec(defaultRef)?.[1];
    return (remote ?? local) === branch;
  }
}
