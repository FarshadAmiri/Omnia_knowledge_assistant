# Aurora Robotics — Atlas-7 Product Specification

## Overview

The Atlas-7 is Aurora Robotics' flagship warehouse manipulation robot. It supports a payload of 45 kg, a maximum reach of 2.4 meters, and an IP54 environmental rating. Atlas-7 units ship with AuroraOS 3.2 and a 3-year standard warranty, extendable to 5 years.

## Safety Systems

Atlas-7 implements ISO 3691-4 compliant safety monitoring. The safe operating speed near human workers is 0.8 m/s; the emergency stop reaction time is under 120 ms. Light curtains and 3D ToF scanners create a 1.5-meter protective separation zone. Safety PLC firmware is updated quarterly.

## Battery and Charging

The 48 V lithium-iron-phosphate battery provides 10 hours of typical warehouse operation. Opportunity charging recovers 60% capacity in 40 minutes using the AuroraDock station. Battery lifespan is rated for 4,000 cycles at 80% depth of discharge. Batteries must be replaced by certified technicians only.

## Maintenance Schedule

Daily: visual inspection of grippers and scanners. Weekly: calibration of the 3D ToF scanner, cleaning of dust filters. Every 500 operating hours: lubrication of joint modules, belt tension check. Every 2,000 hours: replacement of the wrist joint harmonic drive and full safety-system diagnostic. All maintenance events must be logged in the AuroraFleet portal.

## Compatibility

Atlas-7 integrates with WMS systems through the AuroraBridge middleware (REST and MQTT). Supported WMS vendors: LogiStar (v4.2+), FlowHub (v2.8+), and CascadeWMS (v1.9+). Custom integrations require the Aurora Robotics integration team.
