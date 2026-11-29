// Partner Ads: UTC timestamps in the form SQLite's CURRENT_TIMESTAMP writes ('YYYY-MM-DD HH:MM:SS'), so they compare as text.
export const sqlTime = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
export const parseSql = (t) => Date.parse(`${String(t).replace(" ", "T")}Z`);
