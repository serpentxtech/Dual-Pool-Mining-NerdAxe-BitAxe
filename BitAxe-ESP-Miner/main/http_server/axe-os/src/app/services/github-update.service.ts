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

  public getReleases(): Observable<GithubRelease[]> {
    return this.httpClient.get<GitlabRelease[]>(this.baseReleasesUrl).pipe(
      map((releases: GitlabRelease[]) => releases.map(r => this.toRelease(r))),
      map((releases: GithubRelease[]) => releases.filter((release: GithubRelease) => !release.prerelease))
    );
  }

}
