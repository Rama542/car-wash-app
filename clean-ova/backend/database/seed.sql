INSERT INTO service_areas(pincode,area_name,is_active) VALUES ('560067','Kadugodi / Whitefield',TRUE) ON DUPLICATE KEY UPDATE area_name=VALUES(area_name),is_active=TRUE;
INSERT INTO pricing(car_type,service_type,price) VALUES
('hatchback','normal',299),('hatchback','deep',599),('sedan','normal',349),('sedan','deep',699),('suv','normal',399),('suv','deep',799)
ON DUPLICATE KEY UPDATE price=VALUES(price);
