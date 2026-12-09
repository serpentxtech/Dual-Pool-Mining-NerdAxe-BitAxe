import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { GithubRelease, GithubUpdateService } from './github-update.service';

/**
 * A GitLab release, trimmed to the fields the service reads. Shaped like the
 * real GET /projects/:id/releases response so the adapter is exercised against
 * what GitLab actually sends -- notably: no numeric id, `description` instead
 * of `body`, `released_at` instead of `published_at`, and assets nested under
 * assets.links with no size and no prerelease flag anywhere.
 */
function gitlabRelease(tag: string, overrides: any = {}) {
  return {
    tag_name: tag,
    name: `${tag} - a release`,
    description: 'notes for ' + tag,
    released_at: '2026-12-06T05:07:18.426Z',
    created_at: '2026-12-06T05:00:00.000Z',
    assets: {
      links: [
        {
          name: 'esp-miner-factory-nerdaxe.bin',
          url: 'https://gitlab.com/api/v4/projects/89926808/packages/generic/firmware/1.7/esp-miner-factory-nerdaxe.bin',
          direct_asset_url:
            'https://gitlab.com/decentralized-mining/Dual-Pool-Mining-NerdAxe-BitAxe/-/releases/' +
            tag + '/downloads/esp-miner-factory-nerdaxe.bin'
        }
      ]
    },
    ...overrides
  };
}

describe('GithubUpdateService', () => {
  let service: GithubUpdateService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(GithubUpdateService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('requests our GitLab project, pinned by numeric id', () => {
    service.getReleases().subscribe();
    const req = httpMock.expectOne(r =>
      r.url.startsWith('https://gitlab.com/api/v4/projects/89926808/releases'));
    expect(req.request.method).toBe('GET');
    req.flush([]);
  });

  it('maps a GitLab release onto the shape the settings page consumes', () => {
    let out: GithubRelease[] = [];
    service.getReleases().subscribe(r => (out = r));

    httpMock.expectOne(r => r.url.includes('/releases'))
      .flush([gitlabRelease('SerpentX-DualPool-1.12')]);

    expect(out.length).toBe(1);
    const r = out[0];
    expect(r.tag_name).toBe('SerpentX-DualPool-1.12');
    expect(r.body).toBe('notes for SerpentX-DualPool-1.12');            // <- description
    expect(r.published_at).toBe('2026-12-06T05:07:18.426Z');  // <- released_at
    expect(r.id).toEqual(jasmine.any(Number));
    expect(r.assets.length).toBe(1);
    expect(r.assets[0].name).toBe('esp-miner-factory-nerdaxe.bin');
    // The device-side allowlist is pinned to the project-id form, so the URL
    // handed to the device must be `url`, never `direct_asset_url`.
    expect(r.assets[0].browser_download_url)
      .toBe('https://gitlab.com/api/v4/projects/89926808/packages/generic/firmware/1.7/esp-miner-factory-nerdaxe.bin');
  });

  it('derives prerelease from the tag, since GitLab has no such flag', () => {
    let stable: GithubRelease[] = [];
    service.getReleases(false).subscribe(r => (stable = r));
    httpMock.expectOne(r => r.url.includes('/releases')).flush([
      gitlabRelease('SerpentX-DualPool-1.12'),
      gitlabRelease('SerpentX-DualPool-1.13-rc1'),
    ]);
    expect(stable.map(r => r.tag_name)).toEqual(['SerpentX-DualPool-1.12']);

    let pre: GithubRelease[] = [];
    service.getReleases(true).subscribe(r => (pre = r));
    httpMock.expectOne(r => r.url.includes('/releases')).flush([
      gitlabRelease('SerpentX-DualPool-1.12'),
      gitlabRelease('SerpentX-DualPool-1.13-rc1'),
    ]);
    expect(pre.map(r => r.tag_name)).toEqual(['SerpentX-DualPool-1.13-rc1']);
  });

  it('flags the newest stable release as latest without a second request', () => {
    let out: GithubRelease[] = [];
    service.getReleases().subscribe(r => (out = r));
    // GitLab returns releases newest-first; only this one request is made.
    httpMock.expectOne(r => r.url.includes('/releases')).flush([
      gitlabRelease('SerpentX-DualPool-1.12'),
      gitlabRelease('SerpentX-DualPool-1.11'),
    ]);
    expect(out.map(r => !!r.isLatest)).toEqual([true, false]);
  });

  it('flags the highest version as latest, not the newest by date', () => {
    let out: GithubRelease[] = [];
    service.getReleases().subscribe(r => (out = r));
    // Listed newest released_at first, as GitLab does: an older release that
    // was recreated would sort to the top here.
    httpMock.expectOne(r => r.url.includes('/releases')).flush([
      gitlabRelease('SerpentX-DualPool-1.9'),
      gitlabRelease('SerpentX-DualPool-1.12'),
      gitlabRelease('SerpentX-DualPool-1.10'),
    ]);
    expect(out.map(r => r.tag_name)).toEqual(['SerpentX-DualPool-1.12', 'SerpentX-DualPool-1.10', 'SerpentX-DualPool-1.9']);
    expect(out.map(r => !!r.isLatest)).toEqual([true, false, false]);
  });

  it('never offers an upcoming release', () => {
    let out: GithubRelease[] = [];
    service.getReleases().subscribe(r => (out = r));
    httpMock.expectOne(r => r.url.includes('/releases')).flush([
      gitlabRelease('SerpentX-DualPool-2.0', { upcoming_release: true }),
      gitlabRelease('SerpentX-DualPool-1.10'),
    ]);
    expect(out.map(r => r.tag_name)).toEqual(['SerpentX-DualPool-1.10']);
    expect(out[0].isLatest).toBeTrue();
  });

  it('reads every page before choosing the latest', () => {
    let out: GithubRelease[] = [];
    service.getReleases().subscribe(r => (out = r));
    // A full first page (50) used to satisfy the 10 wanted and stop the
    // fetch, so the higher version on page 2 was never seen.
    const page1 = Array.from({ length: 50 }, (_, i) => gitlabRelease('SerpentX-DualPool-1.0.' + (i + 1)));
    httpMock.expectOne(r => r.url.includes('page=1')).flush(page1);
    httpMock.expectOne(r => r.url.includes('page=2')).flush([gitlabRelease('SerpentX-DualPool-2.0')]);
    expect(out.length).toBe(10);
    expect(out[0].tag_name).toBe('SerpentX-DualPool-2.0');
    expect(out[0].isLatest).toBeTrue();
    expect(out[1].tag_name).toBe('SerpentX-DualPool-1.0.50');
  });

  it('gives the same release a stable id across refetches', () => {
    const ids: number[] = [];
    for (let i = 0; i < 2; i++) {
      service.getReleases().subscribe(r => ids.push(r[0].id));
      httpMock.expectOne(r => r.url.includes('/releases'))
        .flush([gitlabRelease('SerpentX-DualPool-1.12')]);
    }
    expect(ids[0]).toBe(ids[1]);
  });

  it('survives a release with no assets', () => {
    let out: GithubRelease[] = [];
    service.getReleases().subscribe(r => (out = r));
    httpMock.expectOne(r => r.url.includes('/releases'))
      .flush([gitlabRelease('SerpentX-DualPool-1.12', { assets: {}, description: null })]);
    expect(out[0].assets).toEqual([]);
    expect(out[0].body).toBe('');
  });
  describe('compareVersions', () => {
    it('compares the major number of a real tag', () => {
      expect(service.compareVersions('SerpentX-DualPool-1.12', 'SerpentX-DualPool-2.0')).toBe(-1);
      expect(service.compareVersions('SerpentX-DualPool-2.0', 'SerpentX-DualPool-1.12')).toBe(1);
    });

    it('orders minors numerically, not as text', () => {
      expect(service.compareVersions('SerpentX-DualPool-1.9', 'SerpentX-DualPool-1.12')).toBe(-1);
      expect(service.compareVersions('SerpentX-DualPool-1.12', 'SerpentX-DualPool-1.11')).toBe(1);
    });

    it('treats equal versions as equal, and ignores a prerelease suffix', () => {
      expect(service.compareVersions('SerpentX-DualPool-1.12', 'SerpentX-DualPool-1.12')).toBe(0);
      expect(service.compareVersions('SerpentX-DualPool-1.13-rc1', 'SerpentX-DualPool-1.12')).toBe(1);
    });

    it('still handles a v-prefixed tag', () => {
      expect(service.compareVersions('v0.1.11', 'v0.1.10')).toBe(1);
      expect(service.compareVersions('v0.1.9', 'v0.1.10')).toBe(-1);
    });
  });
});
