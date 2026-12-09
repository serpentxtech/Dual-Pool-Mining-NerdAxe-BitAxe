import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

// NAMING: this fork is hosted on GitLab, but the service class and the
// release/asset interfaces below keep their original GitHub names, because the
// update panel and its spec import these symbols. The shapes below are what the
// UI consumes; GitLab's own response shape is `GitlabRelease`, and
// `toRelease()` is the single place the two meet.

interface GithubAsset {
  id: number;
  name: string;
  browser_download_url: string;
  size: number;
}

interface GithubRelease {
  id: number;
  tag_name: string;
  name: string;
  prerelease: boolean;
  body: string;
  published_at: string;
  html_url: string;
  assets: GithubAsset[];
}

/**
 * A release as GitLab returns it from GET /projects/:id/releases.
 * See https://docs.gitlab.com/api/releases/
 */
interface GitlabAssetLink {
  name: string;
  url: string;
  direct_asset_url?: string;
}

interface GitlabRelease {
  tag_name: string;
  name: string;
  description: string | null;
  released_at: string;
  created_at: string;
  assets?: { links?: GitlabAssetLink[] };
  _links?: { self?: string };
  upcoming_release?: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class GithubUpdateService {

  // SerpentX dual-pool fork: show OUR releases in the update panel, not
  // upstream bitaxeorg/esp-miner (whose firmware would overwrite the dual-pool
  // build).
  //
  // Pinned to the numeric project id, not the namespace path: a project can be
  // renamed or moved and the id cannot.
  private readonly baseReleasesUrl =
    'https://gitlab.com/api/v4/projects/89926808/releases';

  // GitLab releases carry no "prerelease" flag -- its `upcoming_release` field
  // means "the release date is in the future", which is a different thing -- so
  // derive the flag from the tag.
  private static readonly PRERELEASE_TAG = /-(rc|alpha|beta|pre)/i;

  constructor(
    private httpClient: HttpClient
  ) { }

  /**
   * GitLab identifies a release by its tag and returns no numeric id. Derive a
   * deterministic 32-bit FNV-1a hash of the tag so the field the UI expects is
   * present and stable: tags are unique within a project, and the same tag
   * always hashes to the same id.
   */
  private stableId(key: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  /** Adapt one GitLab release to the shape the update panel consumes. */
  private toRelease(r: GitlabRelease): GithubRelease {
    const links = r.assets?.links ?? [];
    return {
      id: this.stableId(r.tag_name),
      tag_name: r.tag_name,
      name: r.name || r.tag_name,
      prerelease: GithubUpdateService.PRERELEASE_TAG.test(r.tag_name),
      body: r.description ?? '',
      published_at: r.released_at || r.created_at,
      // GitLab's equivalent of html_url: the release page. The panel links the
      // release title to it.
      html_url: r._links?.self ?? '',
      assets: links.map(l => ({
        id: this.stableId(`${r.tag_name}/${l.name}`),
        name: l.name,
        // `url` rather than `direct_asset_url`: both resolve, but `url` is
        // pinned to the numeric project id and answers without a redirect.
        // Release assets are published to the generic package registry; see
        // RELEASING.md for why the project upload area is not used.
        browser_download_url: l.url,
        // GitLab asset links carry no size, and nothing in the UI reads it.
        size: 0
      }))
    };
  }

  /**
   * Stable releases, highest version first. The update panel shows
   * releases[0] as the latest, so the order matters: GitLab lists releases by
   * released_at, and a deleted-and-recreated or back-dated older release
   * would otherwise come first. Upcoming releases (release date still in the
   * future) are not out yet and are dropped. per_page=100 because GitLab's
   * default page is 20, and the highest version has to be on the page read.
   */
  public getReleases(): Observable<GithubRelease[]> {
    return this.httpClient.get<GitlabRelease[]>(`${this.baseReleasesUrl}?per_page=100`).pipe(
      map((releases: GitlabRelease[]) => releases
        .filter(r => r.upcoming_release !== true)
        .map(r => this.toRelease(r))
        .filter((release: GithubRelease) => !release.prerelease)
        .sort((a, b) => this.compareVersions(b.tag_name, a.tag_name)))
    );
  }

  /**
   * The numeric part of a tag, e.g. [1, 12] for "SerpentX-DualPool-1.12":
   * the trailing dotted number after dropping any prerelease suffix.
   */
  private versionNumbers(v: string): number[] {
    const base = v.trim().replace(/-(rc|alpha|beta|pre)[0-9.]*$/i, '');
    const m = base.match(/(\d+(?:\.\d+)*)$/);
    return m ? m[1].split('.').map(p => parseInt(p, 10)) : [];
  }

  /** 1 if v1 > v2, -1 if v1 < v2, 0 if equal, comparing every component. */
  private compareVersions(v1: string, v2: string): number {
    const a = this.versionNumbers(v1);
    const b = this.versionNumbers(v2);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = (a[i] || 0) - (b[i] || 0);
      if (d !== 0) return d > 0 ? 1 : -1;
    }
    return 0;
  }

}
