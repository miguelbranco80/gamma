-- Independent, finite owner examples. Four dimensions vary together around
-- the moisture limits. Fewer combinations suffice for input and event edges.
CREATE TABLE cases (
  id INTEGER PRIMARY KEY, seed INTEGER, kg INTEGER, retry INTEGER,
  observation TEXT, wet INTEGER, yard TEXT, withdrawal TEXT
);
WITH
  flags(v) AS (VALUES(0),(1)),
  readings(v) AS (VALUES(0),(119),(120),(121),(139),(140),(141),(1000)),
  outcomes(v) AS (VALUES('Booked'),('Full'),('TimedOut'),('UncertainCrash'))
INSERT INTO cases(seed,kg,retry,observation,wet,yard,withdrawal)
  SELECT s.v,201,t.v,'match',w.v,y.v,'none'
  FROM flags s CROSS JOIN flags t CROSS JOIN readings w CROSS JOIN outcomes y
  WHERE y.v='Booked' OR w.v=120;
WITH
  weights(v) AS (VALUES(1),(99),(100),(101),(199),(200),(43999),(44000)),
  flags(v) AS (VALUES(0),(1))
INSERT INTO cases(seed,kg,retry,observation,wet,yard,withdrawal)
  SELECT s.v,k.v,t.v,'match',116,'Booked','none'
  FROM flags s CROSS JOIN flags t CROSS JOIN weights k;
WITH
  bad(v,w) AS (VALUES('other',119),('other',141),('Missing',NULL)),
  flags(v) AS (VALUES(0),(1))
INSERT INTO cases(seed,kg,retry,observation,wet,yard,withdrawal)
  SELECT s.v,3890,t.v,b.v,b.w,'Booked','none'
  FROM flags s CROSS JOIN flags t CROSS JOIN bad b;
WITH flags(v) AS (VALUES(0),(1))
INSERT INTO cases(seed,kg,retry,observation,wet,yard,withdrawal)
  SELECT v,4080,1,'TimedOut',NULL,'Booked','none' FROM flags;
WITH
  stages(v) AS (VALUES('lab'),('yard')),
  flags(v) AS (VALUES(0),(1))
INSERT INTO cases(seed,kg,retry,observation,wet,yard,withdrawal)
  SELECT s.v,1717,t.v,'match',120,'Booked',x.v
  FROM flags s CROSS JOIN flags t CROSS JOIN stages x;

CREATE VIEW expectations AS
WITH limits(seed, hi) AS (VALUES(0,140),(1,120)),
decisions AS (
  SELECT c.*,
    CASE
      WHEN withdrawal='lab' THEN 'Withdrawn'
      WHEN observation<>'match' THEN 'Hold'
      WHEN wet>hi THEN 'Dry'
      ELSE 'Reserve'
    END AS route,
    retry + (withdrawal<>'lab') AS tests,
    'LOT-' || id AS lot,
    'BIN-' || (id+27) AS bin,
    'Y-' || (id+707) AS receipt,
    (kg/100) + (kg%100<>0) AS spaces
  FROM cases c JOIN limits USING(seed)
)
SELECT *,
  CASE
    WHEN route<>'Reserve' THEN route
    WHEN yard='Booked' THEN 'Ready'
    WHEN yard='Full' THEN 'Divert'
    ELSE 'Hold'
  END AS status,
  CASE WHEN route='Reserve' AND yard='Booked' THEN receipt ELSE '' END AS ticket
FROM decisions;
