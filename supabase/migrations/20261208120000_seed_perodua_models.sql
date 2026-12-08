-- Seed model Perodua (rekod 1–29 dari senarai Paan "Senarai Model Perodua 2000-2026").
-- Model = lajur "Model", variant = lajur "Generasi / Fasa". sort_order = No asal supaya generasi ikut turutan tahun.
-- notes dibiarkan kosong. Rekod sedia ada (ejaan sama) tak diganda.
insert into public.car_models (brand, model, variant, sort_order, created_by) values
  ('Perodua', 'Kancil', 'Facelift ke-3 (L200)', 1, null),
  ('Perodua', 'Kancil', 'Restyle 2002 + EZi (L200)', 2, null),
  ('Perodua', 'Rusa', 'Gen 1 (asas Zebra S90)', 3, null),
  ('Perodua', 'Kembara', 'Gen 1 (HC-EJ)', 4, null),
  ('Perodua', 'Kembara', 'Gen 1 DVVT', 5, null),
  ('Perodua', 'Kenari', 'Pra-facelift', 6, null),
  ('Perodua', 'Kenari', 'Facelift', 7, null),
  ('Perodua', 'Kelisa', 'Pra-facelift', 8, null),
  ('Perodua', 'Kelisa', 'Facelift', 9, null),
  ('Perodua', 'Myvi', 'Gen 1', 10, null),
  ('Perodua', 'Myvi', 'Gen 1 facelift', 11, null),
  ('Perodua', 'Myvi', 'Gen 2 (Lagi Best)', 12, null),
  ('Perodua', 'Myvi', 'Gen 2 facelift', 13, null),
  ('Perodua', 'Myvi', 'Gen 3', 14, null),
  ('Perodua', 'Myvi', 'Gen 3 facelift', 15, null),
  ('Perodua', 'Viva', 'Gen 1', 16, null),
  ('Perodua', 'Nautica', 'Gen 1 (CBU Jepun)', 17, null),
  ('Perodua', 'Alza', 'Gen 1', 18, null),
  ('Perodua', 'Alza', 'Gen 1 facelift ke-1', 19, null),
  ('Perodua', 'Alza', 'Gen 1 facelift ke-2', 20, null),
  ('Perodua', 'Alza', 'Gen 2', 21, null),
  ('Perodua', 'Axia', 'Gen 1', 22, null),
  ('Perodua', 'Axia', 'Gen 1 facelift ke-1', 23, null),
  ('Perodua', 'Axia', 'Gen 1 facelift ke-2', 24, null),
  ('Perodua', 'Axia', 'Gen 2', 25, null),
  ('Perodua', 'Bezza', 'Gen 1', 26, null),
  ('Perodua', 'Bezza', 'Gen 1 facelift', 27, null),
  ('Perodua', 'Aruz', 'Gen 1', 28, null),
  ('Perodua', 'Ativa', 'Gen 1', 29, null)
on conflict do nothing;
