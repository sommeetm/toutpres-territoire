const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const BAN_URL = "https://data.geopf.fr/geocodage/search";

// Recherche par code INSEE / nom d'aire OSM d'Amiens sans dépendre d'un seul tag admin_level
const query = `
[out:json][timeout:30];
(
  area["ref:INSEE"="80021"];
  area["boundary"="administrative"]["name"="Amiens"];
)->.commune;
(
  nwr["amenity"="clinic"](area.commune);
  nwr["healthcare"="clinic"](area.commune);
  nwr["amenity"="doctors"](area.commune);
  nwr["healthcare"="centre"](area.commune);
  nwr["healthcare"="doctor"](area.commune);
  nwr["healthcare"="health_centre"](area.commune);
  nwr["name"~"maison de santé|maison médicale|pôle santé|centre médical|msp",i](area.commune);
);
out center tags;
`;

async function geocodeBan(adresse) {
  if (!adresse) return null;
  const params = new URLSearchParams({
    q: adresse,
    citycode: "80021",
    limit: "1",
  });
  const res = await fetch(`${BAN_URL}?${params.toString()}`);
  if (!res.ok) return null;
  const data = await res.json();
  const feat = data?.features?.[0];
  if (!feat) return null;
  const [lon, lat] = feat.geometry?.coordinates || [];
  return {
    label: feat.properties?.label || null,
    postcode: feat.properties?.postcode || null,
    citycode: feat.properties?.citycode || null,
    lat: typeof lat === "number" ? lat : null,
    lon: typeof lon === "number" ? lon : null,
  };
}

async function main() {
  const res = await fetch(OVERPASS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `data=${encodeURIComponent(query)}`,
  });

  if (!res.ok) {
    throw new Error(`Overpass HTTP ${res.status}`);
  }

  const data = await res.json();
  const elements = Array.isArray(data?.elements) ? data.elements : [];
  console.log(`Éléments OSM trouvés sur Amiens : ${elements.length}`);

  for (const el of elements) {
    const tags = el.tags || {};
    const lat = el.lat ?? el.center?.lat ?? null;
    const lon = el.lon ?? el.center?.lon ?? null;
    const rue = [tags["addr:housenumber"], tags["addr:street"]]
      .filter(Boolean)
      .join(" ");
    const adresseBrute = [
      rue,
      tags["addr:postcode"],
      tags["addr:city"] || "Amiens",
    ]
      .filter(Boolean)
      .join(", ");

    const ban = adresseBrute ? await geocodeBan(adresseBrute) : null;

    console.log({
      osm: `${el.type}/${el.id}`,
      nom: tags.name || null,
      healthcare: tags.healthcare || null,
      amenity: tags.amenity || null,
      opening_hours: tags.opening_hours || null,
      telephone: tags.phone || tags["contact:phone"] || null,
      email: tags.email || tags["contact:email"] || null,
      website: tags.website || tags["contact:website"] || null,
      osmCoords: { lat, lon },
      adresseBrute: adresseBrute || null,
      ban,
    });
  }
}

main().catch((err) => {
  console.error("Erreur test Amiens :", err);
  process.exit(1);
});
