-- Items and categories are different things.
-- Until now the "categories" were really items (Milk, Sugar, Cups...). Categories are now a short list of broad groups (Groceries, Supplies,
-- Fuel...) and what the person said ("milk") is kept as the item name on the entry. This moves existing data over: nothing is deleted from
-- the ledger, entries keep their amounts, dates and postings; only their category changes to the group the item belongs to, and the
-- item name is kept in the description.

CREATE TEMP TABLE new_group (slug text PRIMARY KEY, name text NOT NULL, kind text NOT NULL);
INSERT INTO new_group (slug, name, kind) VALUES
  ('groceries', 'Groceries & Ingredients', 'STOCK'),
  ('goods', 'Stock & raw materials', 'STOCK'),
  ('supplies', 'Supplies & Stationery', 'OPERATING'),
  ('fuel', 'Fuel & Gas', 'OPERATING'),
  ('transport', 'Transport', 'OPERATING'),
  ('rent', 'Rent', 'OPERATING'),
  ('utilities', 'Utilities', 'OPERATING'),
  ('repairs', 'Repairs & Maintenance', 'OPERATING'),
  ('labour', 'Labour', 'OPERATING'),
  ('licence_tax', 'Licences & Taxes', 'OPERATING'),
  ('other_expense', 'Other expenses', 'OPERATING');

CREATE TEMP TABLE item_map (old_slug text PRIMARY KEY, group_slug text NOT NULL, item_name text NOT NULL);
INSERT INTO item_map (old_slug, group_slug, item_name) VALUES
  ('milk', 'groceries', 'Milk'),
  ('sugar', 'groceries', 'Sugar'),
  ('tea_powder', 'groceries', 'Tea powder'),
  ('coffee_powder', 'groceries', 'Coffee powder'),
  ('flour', 'groceries', 'Flour'),
  ('butter', 'groceries', 'Butter'),
  ('oil', 'groceries', 'Cooking oil'),
  ('eggs', 'groceries', 'Eggs'),
  ('rice_dal', 'groceries', 'Rice and dal'),
  ('vegetables', 'groceries', 'Vegetables'),
  ('fruits', 'groceries', 'Fruits'),
  ('chicken', 'groceries', 'Chicken'),
  ('mutton', 'groceries', 'Mutton'),
  ('fish', 'groceries', 'Fish'),
  ('flowers_jasmine', 'goods', 'Jasmine'),
  ('flowers_marigold', 'goods', 'Marigold'),
  ('flowers_rose', 'goods', 'Rose'),
  ('flowers', 'goods', 'Flowers'),
  ('paan_leaves', 'goods', 'Paan leaves'),
  ('supari', 'goods', 'Supari'),
  ('tobacco', 'goods', 'Tobacco products'),
  ('cold_drinks', 'goods', 'Cold drinks'),
  ('snacks', 'groceries', 'Snacks'),
  ('bread_stock', 'groceries', 'Bread and buns'),
  ('cups', 'supplies', 'Cups and plates'),
  ('packaging', 'supplies', 'Packaging'),
  ('gas', 'fuel', 'Gas'),
  ('spare_parts', 'goods', 'Spare parts'),
  ('lubricants', 'goods', 'Oil and lubricants'),
  ('tools', 'repairs', 'Tools'),
  ('detergent', 'supplies', 'Detergent and soap'),
  ('water_cans', 'goods', 'Water cans'),
  ('scrap_material', 'goods', 'Scrap bought'),
  ('spices', 'groceries', 'Spices'),
  ('stationery', 'supplies', 'Stationery'),
  ('tissue', 'supplies', 'Tissues and napkins'),
  ('petrol', 'fuel', 'Petrol and fuel'),
  ('electricity', 'utilities', 'Electricity'),
  ('water_bill', 'utilities', 'Water bill'),
  ('phone_internet', 'utilities', 'Phone and internet'),
  ('cleaning', 'supplies', 'Cleaning');

-- 1. Every business gets every group (those it lacks), and the standard groups take their new names.
INSERT INTO "Category" (id, "businessId", slug, name, kind, aliases, "isCustom", archived, "createdAt")
SELECT md5(random()::text || clock_timestamp()::text || b.id || g.slug), b.id, g.slug, g.name, g.kind::"CategoryKind", ARRAY[]::text[], false, false, now()
FROM "Business" b CROSS JOIN new_group g
WHERE NOT EXISTS (SELECT 1 FROM "Category" c WHERE c."businessId" = b.id AND c.slug = g.slug);

UPDATE "Category" c SET name = g.name FROM new_group g WHERE c.slug = g.slug AND c."isCustom" = false;

-- 2. Entries recorded under an item move to its group, keeping the item as their name.
UPDATE "Transaction" t
SET "categoryId" = g.id, description = COALESCE(t.description, m.item_name)
FROM "Category" o
JOIN item_map m ON m.old_slug = o.slug
JOIN "Category" g ON g."businessId" = o."businessId" AND g.slug = m.group_slug
WHERE t."categoryId" = o.id;

-- 3. Budgets and monthly repeats that pointed at an item point at its group (and two budgets for the same group become one).
UPDATE "Budget" b SET "categorySlug" = m.group_slug FROM item_map m WHERE b."categorySlug" = m.old_slug;
DELETE FROM "Budget" a USING "Budget" b WHERE a."businessId" = b."businessId" AND a."categorySlug" IS NOT DISTINCT FROM b."categorySlug" AND a.id > b.id;
UPDATE "Recurring" r SET "categorySlug" = m.group_slug FROM item_map m WHERE r."categorySlug" = m.old_slug;

-- 4. The old item rows are no longer categories.
DELETE FROM "Category" c USING item_map m
WHERE c.slug = m.old_slug
  AND NOT EXISTS (SELECT 1 FROM "Transaction" t WHERE t."categoryId" = c.id)
  AND NOT EXISTS (SELECT 1 FROM "Category" ch WHERE ch."parentId" = c.id);

DROP TABLE new_group, item_map;
