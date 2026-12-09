import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { GithubUpdateService } from './github-update.service';

/**
 * A GitLab release, trimmed to the fields the service reads. Shaped like the
 * real GET /projects/:id/releases response: no numeric id, `description`
 * instead of `body`, `_links.self` instead of `html_url`, and assets nested
 * under assets.links.
 */
function gitlabRelease(tag: string, overrides: any = {}) {
  return {
    tag_name: tag,
    name: `${tag} - a release`,
    description: 'notes for ' + tag,
    released_at: '2026-12-06T05:07:18.426Z',
    created_at: '2026-12-06T05:00:00.000Z',
    _links: {
      self: 'https://gitlab.com/decentralized-mining/Dual-Pool-Mining-NerdAxe-BitAxe/-/releases/' + tag
    },
    assets: {
      links: [
        { name: 'esp-miner.bin', url: 'https://gitlab.com/api/v4/projects/89926808/packages/generic/firmware/1.11/esp-miner.bin' },
        { name: 'www.bin', url: 'https://gitlab.com/api/v4/projects/89926808/packages/generic/firmware/1.11/www.bin' }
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
      providers: [provideHttpClient(), provideHttpClientTesting()]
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
    const req = httpMock.expectOne('https://gitlab.com/api/v4/projects/89926808/releases?per_page=100');
    expect(req.request.method).toBe('GET');
    req.flush([]);
  });

  it('maps the fields the update panel renders', () => {
    let out: any[] = [];
    service.getReleases().subscribe(r => (out = r));
    httpMock.expectOne(r => r.url.includes('/releases'))
      .flush([gitlabRelease('SerpentX-DualPool-1.11')]);

    expect(out.length).toBe(1);
    const r = out[0];
    expect(r.body).toBe('notes for SerpentX-DualPool-1.11');  // <- description
    // The panel links the release title to html_url, which GitLab calls
    // _links.self. Without this mapping the link would render empty.
    expect(r.html_url)
      .toBe('https://gitlab.com/decentralized-mining/Dual-Pool-Mining-NerdAxe-BitAxe/-/releases/SerpentX-DualPool-1.11');
    // The panel matches assets by exact filename, so the names must pass
    // through untouched.
    expect(r.assets.map((a: any) => a.name)).toEqual(['esp-miner.bin', 'www.bin']);
    expect(r.assets[0].browser_download_url)
      .toBe('https://gitlab.com/api/v4/projects/89926808/packages/generic/firmware/1.11/esp-miner.bin');
  });

  it('drops prereleases, which GitLab does not flag, using the tag', () => {
    let out: any[] = [];
    service.getReleases().subscribe(r => (out = r));
    httpMock.expectOne(r => r.url.includes('/releases')).flush([
      gitlabRelease('SerpentX-DualPool-1.12-rc1'),
      gitlabRelease('SerpentX-DualPool-1.11')
    ]);
    // The panel takes releases[0] as "latest", so a prerelease surviving the
    // filter would be offered as the current build.
    expect(out.map((r: any) => r.tag_name)).toEqual(['SerpentX-DualPool-1.11']);
  });

  it('puts the highest version first, since the panel shows releases[0]', () => {
    let out: any[] = [];
    service.getReleases().subscribe(r => (out = r));
    // Newest released_at first, as GitLab lists them: a recreated older
    // release would sort to the top by date.
    httpMock.expectOne(r => r.url.includes('/releases')).flush([
      gitlabRelease('SerpentX-DualPool-1.9'),
      gitlabRelease('SerpentX-DualPool-1.12'),
      gitlabRelease('SerpentX-DualPool-1.10')
    ]);
    expect(out.map((r: any) => r.tag_name))
      .toEqual(['SerpentX-DualPool-1.12', 'SerpentX-DualPool-1.10', 'SerpentX-DualPool-1.9']);
  });

  it('drops upcoming releases', () => {
    let out: any[] = [];
    service.getReleases().subscribe(r => (out = r));
    httpMock.expectOne(r => r.url.includes('/releases')).flush([
      gitlabRelease('SerpentX-DualPool-2.0', { upcoming_release: true }),
      gitlabRelease('SerpentX-DualPool-1.12')
    ]);
    expect(out.map((r: any) => r.tag_name)).toEqual(['SerpentX-DualPool-1.12']);
  });

  it('survives a release with no assets and no notes', () => {
    let out: any[] = [];
    service.getReleases().subscribe(r => (out = r));
    httpMock.expectOne(r => r.url.includes('/releases'))
      .flush([gitlabRelease('SerpentX-DualPool-1.11', { assets: {}, description: null, _links: {} })]);
    expect(out[0].assets).toEqual([]);
    expect(out[0].body).toBe('');
    expect(out[0].html_url).toBe('');
  });
});
