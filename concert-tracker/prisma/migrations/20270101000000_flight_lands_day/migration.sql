SET SESSION lock_wait_timeout = 60;

-- The day the flight there lands (#244): from it on one needs a bed. NULL until the offer is asked for again.
ALTER TABLE `FlightOffer` ADD COLUMN `landsDay` INTEGER NULL;
