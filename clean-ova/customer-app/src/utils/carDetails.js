export const OTHER_MODEL = 'Other / not listed';

export const CAR_MODELS = {
  hatchback: [
    'Honda Jazz', 'Hyundai Grand i10 Nios', 'Hyundai i20', 'Maruti Suzuki Alto K10',
    'Maruti Suzuki Baleno', 'Maruti Suzuki Celerio', 'Maruti Suzuki Ignis',
    'Maruti Suzuki S-Presso', 'Maruti Suzuki Swift', 'Maruti Suzuki WagonR',
    'MG Comet EV', 'Nissan Micra', 'Renault Kwid', 'Tata Altroz', 'Tata Tiago',
    'Toyota Glanza', 'Volkswagen Polo'
  ],
  sedan: [
    'Honda Amaze', 'Honda City', 'Hyundai Aura', 'Hyundai Verna', 'Maruti Suzuki Ciaz',
    'Maruti Suzuki Dzire', 'Skoda Slavia', 'Tata Tigor', 'Toyota Camry', 'Toyota Etios',
    'Volkswagen Virtus'
  ],
  suv: [
    'Honda Elevate', 'Hyundai Alcazar', 'Hyundai Creta', 'Hyundai Exter', 'Hyundai Venue',
    'Jeep Compass', 'Kia Carens', 'Kia Seltos', 'Kia Sonet', 'Mahindra Bolero',
    'Mahindra Scorpio', 'Mahindra Thar', 'Mahindra XUV 3XO', 'Mahindra XUV700',
    'Maruti Suzuki Brezza', 'Maruti Suzuki Ertiga', 'Maruti Suzuki Fronx',
    'Maruti Suzuki Grand Vitara', 'Maruti Suzuki XL6', 'MG Hector', 'Nissan Magnite',
    'Renault Kiger', 'Tata Harrier', 'Tata Nexon', 'Tata Punch', 'Tata Safari',
    'Toyota Fortuner', 'Toyota Innova', 'Toyota Urban Cruiser Hyryder'
  ]
};

export const formatPlate = value => {
  const raw = String(value || '').trim().toUpperCase();
  if (!/^[A-Z0-9 -]+$/.test(raw)) return '';
  const compact = raw.replace(/[ -]/g, '');
  const regular = compact.match(/^([A-Z]{2})(\d{2})([A-Z]{1,3})(\d{4})$/);
  if (regular && regular[2] !== '00' && regular[4] !== '0000') return `${regular[1]} ${regular[2]} ${regular[3]} ${regular[4]}`;
  const bharat = compact.match(/^(\d{2})(BH)(\d{4})([A-Z]{1,2})$/);
  if (bharat && bharat[3] !== '0000') return `${bharat[1]} BH ${bharat[3]} ${bharat[4]}`;
  return '';
};

export const validCarModel = (type, value) => {
  const model = String(value || '').trim().replace(/\s+/g, ' ');
  if (!model) return false;
  if ((CAR_MODELS[type] || []).includes(model)) return true;
  if (Object.entries(CAR_MODELS).some(([key, models]) => key !== type && models.includes(model))) return false;
  return model.length <= 40 && /^[A-Za-z][A-Za-z0-9 .&/-]{3,39}$/.test(model) && model.split(' ').filter(Boolean).length >= 2;
};

export const modelOptions = type => [...(CAR_MODELS[type] || []), OTHER_MODEL];

export const resolvedModel = (model, other) => (model === OTHER_MODEL ? String(other || '').trim().replace(/\s+/g, ' ') : String(model || '').trim());

export const mapsUrl = booking => {
  const lat = booking?.latitude ?? booking?.customer_lat;
  const lng = booking?.longitude ?? booking?.customer_lng;
  const hasPoint = lat !== null && lng !== null && lat !== undefined && lng !== undefined &&
    String(lat).trim() !== '' && String(lng).trim() !== '' &&
    Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
  const destination = hasPoint ? `${Number(lat)},${Number(lng)}` : encodeURIComponent(String(booking?.address || '').trim());
  return `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=driving`;
};
