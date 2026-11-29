/* How features plug in. Each module calls register({...}) with any of:
     id:          its name
     routes:      { routeName: (params, el) => render into el }   pages it can show
     home:        [{ label, route, order }]                       buttons on the Home page
     dawnPlace:   [(ctx) => {...}]   steps run for each waking place, in module order
     dawnPerson:  [(ctx) => {...}]   steps run for each person at a waking place
     dawnAfter:   [(ctx) => {...}]   steps run once after every place has woken
     placeParts:  [(placeId) => [paths]]  what belongs to a place (for bottles)
     dawnPick:    [{ html(placeId, state) -> html, wire(form, state, reopen), confirm(ids, state) -> Promise<bool> }]
                  extra lines under each place in the Dawn Breaks dialog (the Larder's stores and saves)
     migrate:     (data, fromVersion) => data   upgrades old data
     start:       () => {}           called once at boot */
export const registry = { modules: [], routes: {}, home: [], dawnPlace: [], dawnPerson: [], dawnAfter: [], placeParts: [], dawnPick: [], migrate: [], start: [] };
export function register(m) {
  registry.modules.push(m.id);
  Object.assign(registry.routes, m.routes || {});
  for (const h of m.home || []) registry.home.push(h);
  for (const k of ["dawnPlace", "dawnPerson", "dawnAfter", "placeParts", "dawnPick"]) for (const f of m[k] || []) registry[k].push(f);
  if (m.migrate) registry.migrate.push(m.migrate);
  if (m.start) registry.start.push(m.start);
  registry.home.sort((a, b) => (a.order || 50) - (b.order || 50));
}
