-- Kemas nama variant seed ProCare yang ulang nama model ("EXORA" + "EXORA CVT" -> "EXORA" + "CVT"),
-- supaya paparan tak jadi "EXORA EXORA CVT". 13 baris (ERTIGA, EXORA, IRIZ, PERDANA, PERSONA, SAGA).
-- id kekal sama, jadi vehicles.car_model_id yang dah diset tak terjejas.
update public.car_models
set variant = trim(substr(variant, length(model) + 1))
where lower(variant) like lower(model) || ' %';
