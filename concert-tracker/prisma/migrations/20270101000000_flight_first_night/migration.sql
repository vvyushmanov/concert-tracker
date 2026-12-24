SET SESSION lock_wait_timeout = 60;

-- The first night one needs a bed for after the flight there (#244). NULL until the offer is asked for again.
ALTER TABLE `FlightOffer` ADD COLUMN `firstNight` INTEGER NULL;
