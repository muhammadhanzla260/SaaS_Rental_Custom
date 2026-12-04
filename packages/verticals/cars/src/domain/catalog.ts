/**
 * The car catalog every workspace picks from: the standard rental classes (the US industry ladder, close to
 * ACRISS) and makes with their models, each with the class it usually rents as, its body, seats and fuel.
 * Adding a car = pick a make, pick a model, type the plate; the class and the details fill themselves.
 * Plain data: a business can still type any make or model that is not listed.
 */

export type CatalogClass = {
  code: string;
  name: string;
  /** "Toyota Corolla or similar" */
  example: string;
  /** How customers book it: any car of the class, a model, or one exact car (supercars). */
  bookedAs: 'class' | 'model' | 'vehicle';
  /** Grouping in pickers. */
  group: 'Cars' | 'SUVs' | 'Vans & trucks' | 'Specialty';
};

export const RENTAL_CLASSES: readonly CatalogClass[] = [
  { code: 'ECON', name: 'Economy', example: 'Mitsubishi Mirage or similar', bookedAs: 'class', group: 'Cars' },
  { code: 'COMP', name: 'Compact', example: 'Nissan Versa or similar', bookedAs: 'class', group: 'Cars' },
  { code: 'MID', name: 'Midsize', example: 'Toyota Corolla or similar', bookedAs: 'class', group: 'Cars' },
  { code: 'STD', name: 'Standard', example: 'Volkswagen Jetta or similar', bookedAs: 'class', group: 'Cars' },
  { code: 'FULL', name: 'Full-size', example: 'Toyota Camry or similar', bookedAs: 'class', group: 'Cars' },
  { code: 'PREM', name: 'Premium', example: 'Nissan Maxima or similar', bookedAs: 'class', group: 'Cars' },
  { code: 'LUX', name: 'Luxury', example: 'Mercedes-Benz E-Class or similar', bookedAs: 'model', group: 'Cars' },
  { code: 'CSUV', name: 'Compact SUV', example: 'Toyota RAV4 or similar', bookedAs: 'class', group: 'SUVs' },
  { code: 'MSUV', name: 'Midsize SUV', example: 'Ford Explorer or similar', bookedAs: 'class', group: 'SUVs' },
  { code: 'FSUV', name: 'Full-size SUV', example: 'Chevrolet Tahoe or similar', bookedAs: 'class', group: 'SUVs' },
  { code: 'PSUV', name: 'Premium SUV', example: 'BMW X5 or similar', bookedAs: 'model', group: 'SUVs' },
  { code: 'LSUV', name: 'Luxury SUV', example: 'Range Rover or similar', bookedAs: 'model', group: 'SUVs' },
  { code: 'MINI', name: 'Minivan', example: 'Chrysler Pacifica or similar', bookedAs: 'class', group: 'Vans & trucks' },
  { code: 'VAN', name: 'Passenger van (12-15 seats)', example: 'Ford Transit or similar', bookedAs: 'class', group: 'Vans & trucks' },
  { code: 'PICK', name: 'Pickup truck', example: 'Ford F-150 or similar', bookedAs: 'class', group: 'Vans & trucks' },
  { code: 'EV', name: 'Electric', example: 'Tesla Model 3 or similar', bookedAs: 'model', group: 'Specialty' },
  { code: 'CONV', name: 'Convertible', example: 'Ford Mustang Convertible or similar', bookedAs: 'model', group: 'Specialty' },
  { code: 'SPORT', name: 'Sports car', example: 'Porsche 911', bookedAs: 'vehicle', group: 'Specialty' },
  { code: 'EXOTIC', name: 'Exotic / supercar', example: 'Lamborghini Huracán', bookedAs: 'vehicle', group: 'Specialty' },
  { code: 'ULUX', name: 'Ultra-luxury', example: 'Rolls-Royce Ghost', bookedAs: 'vehicle', group: 'Specialty' },
];

export type Body = 'sedan' | 'hatchback' | 'suv' | 'crossover' | 'coupe' | 'convertible' | 'pickup' | 'van' | 'minivan' | 'wagon';
export type Fuel = 'petrol' | 'diesel' | 'hybrid' | 'electric';
export type CatalogModel = { make: string; model: string; classCode: string; body: Body; seats: number; fuel: Fuel };

/** [model, class, body, seats, fuel?] — fuel defaults to petrol. */
type Row = [string, string, Body, number, Fuel?];

const MAKES: Record<string, Row[]> = {
  Acura: [['Integra', 'MID', 'hatchback', 5], ['TLX', 'PREM', 'sedan', 5], ['RDX', 'PSUV', 'suv', 5], ['MDX', 'PSUV', 'suv', 7], ['ZDX', 'EV', 'suv', 5, 'electric']],
  'Alfa Romeo': [['Giulia', 'LUX', 'sedan', 5], ['Stelvio', 'PSUV', 'suv', 5], ['Tonale', 'CSUV', 'suv', 5, 'hybrid']],
  'Aston Martin': [['Vantage', 'EXOTIC', 'coupe', 2], ['DB12', 'EXOTIC', 'coupe', 4], ['DBS', 'EXOTIC', 'coupe', 2], ['DBX', 'LSUV', 'suv', 5], ['Vanquish', 'EXOTIC', 'coupe', 2]],
  Audi: [['A3', 'PREM', 'sedan', 5], ['A4', 'LUX', 'sedan', 5], ['A5', 'LUX', 'coupe', 4], ['A6', 'LUX', 'sedan', 5], ['A7', 'LUX', 'hatchback', 5], ['A8', 'LUX', 'sedan', 5], ['Q3', 'CSUV', 'suv', 5], ['Q5', 'PSUV', 'suv', 5], ['Q7', 'PSUV', 'suv', 7], ['Q8', 'LSUV', 'suv', 5], ['Q4 e-tron', 'EV', 'suv', 5, 'electric'], ['Q8 e-tron', 'EV', 'suv', 5, 'electric'], ['e-tron GT', 'EV', 'sedan', 4, 'electric'], ['R8', 'EXOTIC', 'coupe', 2], ['RS6 Avant', 'SPORT', 'wagon', 5], ['TT', 'SPORT', 'coupe', 4]],
  Bentley: [['Bentayga', 'ULUX', 'suv', 5], ['Continental GT', 'ULUX', 'coupe', 4], ['Continental GTC', 'ULUX', 'convertible', 4], ['Flying Spur', 'ULUX', 'sedan', 5]],
  BMW: [['2 Series', 'PREM', 'coupe', 4], ['3 Series', 'LUX', 'sedan', 5], ['4 Series', 'LUX', 'coupe', 4], ['4 Series Convertible', 'CONV', 'convertible', 4], ['5 Series', 'LUX', 'sedan', 5], ['7 Series', 'LUX', 'sedan', 5], ['8 Series', 'SPORT', 'coupe', 4], ['X1', 'CSUV', 'suv', 5], ['X3', 'PSUV', 'suv', 5], ['X5', 'PSUV', 'suv', 5], ['X6', 'PSUV', 'suv', 5], ['X7', 'LSUV', 'suv', 7], ['XM', 'LSUV', 'suv', 5, 'hybrid'], ['i4', 'EV', 'sedan', 5, 'electric'], ['i5', 'EV', 'sedan', 5, 'electric'], ['i7', 'EV', 'sedan', 5, 'electric'], ['iX', 'EV', 'suv', 5, 'electric'], ['M3', 'SPORT', 'sedan', 5], ['M4', 'SPORT', 'coupe', 4], ['M5', 'SPORT', 'sedan', 5], ['Z4', 'CONV', 'convertible', 2]],
  Bugatti: [['Chiron', 'EXOTIC', 'coupe', 2]],
  Buick: [['Encore GX', 'CSUV', 'suv', 5], ['Envista', 'CSUV', 'crossover', 5], ['Envision', 'CSUV', 'suv', 5], ['Enclave', 'MSUV', 'suv', 7]],
  BYD: [['Atto 3', 'EV', 'suv', 5, 'electric'], ['Seal', 'EV', 'sedan', 5, 'electric'], ['Dolphin', 'EV', 'hatchback', 5, 'electric'], ['Han', 'EV', 'sedan', 5, 'electric'], ['Song Plus', 'CSUV', 'suv', 5, 'hybrid']],
  Cadillac: [['CT4', 'PREM', 'sedan', 5], ['CT5', 'LUX', 'sedan', 5], ['XT4', 'PSUV', 'suv', 5], ['XT5', 'PSUV', 'suv', 5], ['XT6', 'PSUV', 'suv', 7], ['Escalade', 'LSUV', 'suv', 7], ['Escalade ESV', 'LSUV', 'suv', 8], ['Lyriq', 'EV', 'suv', 5, 'electric']],
  Chery: [['Tiggo 4 Pro', 'CSUV', 'suv', 5], ['Tiggo 7 Pro', 'CSUV', 'suv', 5], ['Tiggo 8 Pro', 'MSUV', 'suv', 7], ['Arrizo 6', 'MID', 'sedan', 5]],
  Chevrolet: [['Spark', 'ECON', 'hatchback', 4], ['Trax', 'CSUV', 'crossover', 5], ['Trailblazer', 'CSUV', 'suv', 5], ['Malibu', 'FULL', 'sedan', 5], ['Equinox', 'CSUV', 'suv', 5], ['Blazer', 'MSUV', 'suv', 5], ['Traverse', 'MSUV', 'suv', 8], ['Tahoe', 'FSUV', 'suv', 8], ['Suburban', 'FSUV', 'suv', 8], ['Colorado', 'PICK', 'pickup', 5], ['Silverado 1500', 'PICK', 'pickup', 5], ['Camaro', 'SPORT', 'coupe', 4], ['Camaro Convertible', 'CONV', 'convertible', 4], ['Corvette', 'SPORT', 'coupe', 2], ['Bolt EV', 'EV', 'hatchback', 5, 'electric'], ['Equinox EV', 'EV', 'suv', 5, 'electric'], ['Express Passenger', 'VAN', 'van', 15]],
  Chrysler: [['300', 'FULL', 'sedan', 5], ['Pacifica', 'MINI', 'minivan', 7], ['Pacifica Hybrid', 'MINI', 'minivan', 7, 'hybrid'], ['Voyager', 'MINI', 'minivan', 7]],
  Dodge: [['Charger', 'FULL', 'sedan', 5], ['Challenger', 'SPORT', 'coupe', 5], ['Durango', 'MSUV', 'suv', 7], ['Hornet', 'CSUV', 'suv', 5], ['Grand Caravan', 'MINI', 'minivan', 7]],
  Ferrari: [['Roma', 'EXOTIC', 'coupe', 4], ['Roma Spider', 'EXOTIC', 'convertible', 4], ['296 GTB', 'EXOTIC', 'coupe', 2], ['F8 Tributo', 'EXOTIC', 'coupe', 2], ['SF90 Stradale', 'EXOTIC', 'coupe', 2, 'hybrid'], ['812 Superfast', 'EXOTIC', 'coupe', 2], ['Purosangue', 'EXOTIC', 'suv', 4], ['Portofino M', 'EXOTIC', 'convertible', 4], ['12Cilindri', 'EXOTIC', 'coupe', 2]],
  Fiat: [['500', 'ECON', 'hatchback', 4], ['500X', 'CSUV', 'crossover', 5], ['500e', 'EV', 'hatchback', 4, 'electric']],
  Ford: [['Mustang', 'SPORT', 'coupe', 4], ['Mustang Convertible', 'CONV', 'convertible', 4], ['Mustang Mach-E', 'EV', 'suv', 5, 'electric'], ['Escape', 'CSUV', 'suv', 5], ['Bronco Sport', 'CSUV', 'suv', 5], ['Bronco', 'MSUV', 'suv', 5], ['Edge', 'MSUV', 'suv', 5], ['Explorer', 'MSUV', 'suv', 7], ['Expedition', 'FSUV', 'suv', 8], ['Expedition MAX', 'FSUV', 'suv', 8], ['Maverick', 'PICK', 'pickup', 5, 'hybrid'], ['Ranger', 'PICK', 'pickup', 5], ['F-150', 'PICK', 'pickup', 5], ['F-150 Lightning', 'PICK', 'pickup', 5, 'electric'], ['Super Duty F-250', 'PICK', 'pickup', 5, 'diesel'], ['Transit Passenger', 'VAN', 'van', 15], ['Transit Connect', 'MINI', 'van', 7]],
  Genesis: [['G70', 'LUX', 'sedan', 5], ['G80', 'LUX', 'sedan', 5], ['G90', 'LUX', 'sedan', 5], ['GV70', 'PSUV', 'suv', 5], ['GV80', 'LSUV', 'suv', 7], ['GV60', 'EV', 'suv', 5, 'electric']],
  Geely: [['Coolray', 'CSUV', 'suv', 5], ['Emgrand', 'COMP', 'sedan', 5], ['Monjaro', 'MSUV', 'suv', 5], ['Okavango', 'MSUV', 'suv', 7]],
  GMC: [['Terrain', 'CSUV', 'suv', 5], ['Acadia', 'MSUV', 'suv', 7], ['Yukon', 'FSUV', 'suv', 8], ['Yukon XL', 'FSUV', 'suv', 8], ['Canyon', 'PICK', 'pickup', 5], ['Sierra 1500', 'PICK', 'pickup', 5], ['Hummer EV', 'EV', 'pickup', 5, 'electric'], ['Savana Passenger', 'VAN', 'van', 15]],
  Honda: [['Fit', 'ECON', 'hatchback', 5], ['Civic', 'MID', 'sedan', 5], ['Civic Hatchback', 'MID', 'hatchback', 5], ['Accord', 'FULL', 'sedan', 5], ['Accord Hybrid', 'FULL', 'sedan', 5, 'hybrid'], ['HR-V', 'CSUV', 'crossover', 5], ['CR-V', 'CSUV', 'suv', 5], ['CR-V Hybrid', 'CSUV', 'suv', 5, 'hybrid'], ['Passport', 'MSUV', 'suv', 5], ['Pilot', 'MSUV', 'suv', 8], ['Odyssey', 'MINI', 'minivan', 8], ['Ridgeline', 'PICK', 'pickup', 5], ['Prologue', 'EV', 'suv', 5, 'electric']],
  Hyundai: [['Accent', 'COMP', 'sedan', 5], ['Venue', 'CSUV', 'crossover', 5], ['Elantra', 'MID', 'sedan', 5], ['Elantra Hybrid', 'MID', 'sedan', 5, 'hybrid'], ['Sonata', 'FULL', 'sedan', 5], ['Kona', 'CSUV', 'crossover', 5], ['Kona Electric', 'EV', 'crossover', 5, 'electric'], ['Tucson', 'CSUV', 'suv', 5], ['Santa Fe', 'MSUV', 'suv', 7], ['Palisade', 'MSUV', 'suv', 8], ['Santa Cruz', 'PICK', 'pickup', 5], ['Ioniq 5', 'EV', 'suv', 5, 'electric'], ['Ioniq 6', 'EV', 'sedan', 5, 'electric'], ['Staria', 'MINI', 'van', 9]],
  Infiniti: [['Q50', 'PREM', 'sedan', 5], ['QX50', 'PSUV', 'suv', 5], ['QX55', 'PSUV', 'suv', 5], ['QX60', 'PSUV', 'suv', 7], ['QX80', 'LSUV', 'suv', 8]],
  Jaguar: [['XF', 'LUX', 'sedan', 5], ['F-Type', 'SPORT', 'coupe', 2], ['F-Pace', 'PSUV', 'suv', 5], ['E-Pace', 'CSUV', 'suv', 5], ['I-Pace', 'EV', 'suv', 5, 'electric']],
  Jeep: [['Renegade', 'CSUV', 'suv', 5], ['Compass', 'CSUV', 'suv', 5], ['Cherokee', 'MSUV', 'suv', 5], ['Wrangler', 'MSUV', 'suv', 4], ['Wrangler Unlimited', 'MSUV', 'suv', 5], ['Grand Cherokee', 'MSUV', 'suv', 5], ['Grand Cherokee L', 'FSUV', 'suv', 7], ['Wagoneer', 'FSUV', 'suv', 8], ['Grand Wagoneer', 'LSUV', 'suv', 7], ['Gladiator', 'PICK', 'pickup', 5]],
  Kia: [['Rio', 'COMP', 'sedan', 5], ['Picanto', 'ECON', 'hatchback', 4], ['Soul', 'COMP', 'hatchback', 5], ['Forte', 'MID', 'sedan', 5], ['K5', 'FULL', 'sedan', 5], ['Seltos', 'CSUV', 'suv', 5], ['Niro', 'CSUV', 'crossover', 5, 'hybrid'], ['Sportage', 'CSUV', 'suv', 5], ['Sorento', 'MSUV', 'suv', 7], ['Telluride', 'MSUV', 'suv', 8], ['Carnival', 'MINI', 'minivan', 8], ['EV6', 'EV', 'crossover', 5, 'electric'], ['EV9', 'EV', 'suv', 7, 'electric']],
  Lamborghini: [['Huracán', 'EXOTIC', 'coupe', 2], ['Huracán Spyder', 'EXOTIC', 'convertible', 2], ['Revuelto', 'EXOTIC', 'coupe', 2, 'hybrid'], ['Aventador', 'EXOTIC', 'coupe', 2], ['Urus', 'EXOTIC', 'suv', 5], ['Temerario', 'EXOTIC', 'coupe', 2, 'hybrid']],
  'Land Rover': [['Defender 90', 'LSUV', 'suv', 5], ['Defender 110', 'LSUV', 'suv', 7], ['Discovery', 'PSUV', 'suv', 7], ['Discovery Sport', 'PSUV', 'suv', 7], ['Range Rover', 'LSUV', 'suv', 5], ['Range Rover Sport', 'LSUV', 'suv', 5], ['Range Rover Velar', 'PSUV', 'suv', 5], ['Range Rover Evoque', 'PSUV', 'suv', 5]],
  Lexus: [['IS', 'LUX', 'sedan', 5], ['ES', 'LUX', 'sedan', 5], ['LS', 'LUX', 'sedan', 5], ['RC', 'SPORT', 'coupe', 4], ['LC', 'SPORT', 'coupe', 4], ['UX', 'CSUV', 'crossover', 5, 'hybrid'], ['NX', 'PSUV', 'suv', 5], ['RX', 'PSUV', 'suv', 5], ['TX', 'PSUV', 'suv', 7], ['GX', 'LSUV', 'suv', 7], ['LX', 'LSUV', 'suv', 7], ['RZ', 'EV', 'suv', 5, 'electric']],
  Lincoln: [['Corsair', 'PSUV', 'suv', 5], ['Nautilus', 'PSUV', 'suv', 5], ['Aviator', 'PSUV', 'suv', 7], ['Navigator', 'LSUV', 'suv', 8], ['Navigator L', 'LSUV', 'suv', 8]],
  Lucid: [['Air', 'EV', 'sedan', 5, 'electric'], ['Gravity', 'EV', 'suv', 7, 'electric']],
  Maserati: [['Ghibli', 'LUX', 'sedan', 5], ['Quattroporte', 'LUX', 'sedan', 5], ['Grecale', 'PSUV', 'suv', 5], ['Levante', 'LSUV', 'suv', 5], ['GranTurismo', 'SPORT', 'coupe', 4], ['MC20', 'EXOTIC', 'coupe', 2]],
  Mazda: [['Mazda3', 'MID', 'sedan', 5], ['Mazda3 Hatchback', 'MID', 'hatchback', 5], ['CX-30', 'CSUV', 'crossover', 5], ['CX-5', 'CSUV', 'suv', 5], ['CX-50', 'CSUV', 'suv', 5], ['CX-70', 'MSUV', 'suv', 5], ['CX-90', 'MSUV', 'suv', 8], ['MX-5 Miata', 'CONV', 'convertible', 2]],
  McLaren: [['Artura', 'EXOTIC', 'coupe', 2, 'hybrid'], ['750S', 'EXOTIC', 'coupe', 2], ['GT', 'EXOTIC', 'coupe', 2]],
  'Mercedes-Benz': [['A-Class', 'PREM', 'sedan', 5], ['C-Class', 'LUX', 'sedan', 5], ['C-Class Coupe', 'LUX', 'coupe', 4], ['CLA', 'PREM', 'sedan', 5], ['CLE', 'LUX', 'coupe', 4], ['CLE Cabriolet', 'CONV', 'convertible', 4], ['E-Class', 'LUX', 'sedan', 5], ['S-Class', 'LUX', 'sedan', 5], ['Maybach S-Class', 'ULUX', 'sedan', 4], ['GLA', 'CSUV', 'suv', 5], ['GLB', 'CSUV', 'suv', 7], ['GLC', 'PSUV', 'suv', 5], ['GLE', 'PSUV', 'suv', 7], ['GLE Coupe', 'PSUV', 'suv', 5], ['GLS', 'LSUV', 'suv', 7], ['Maybach GLS', 'ULUX', 'suv', 4], ['G-Class', 'LSUV', 'suv', 5], ['EQB', 'EV', 'suv', 7, 'electric'], ['EQE', 'EV', 'sedan', 5, 'electric'], ['EQE SUV', 'EV', 'suv', 5, 'electric'], ['EQS', 'EV', 'sedan', 5, 'electric'], ['EQS SUV', 'EV', 'suv', 7, 'electric'], ['AMG GT', 'SPORT', 'coupe', 4], ['SL', 'CONV', 'convertible', 4], ['Sprinter Passenger', 'VAN', 'van', 15, 'diesel'], ['V-Class', 'MINI', 'van', 7, 'diesel']],
  MG: [['MG3', 'ECON', 'hatchback', 5], ['MG5', 'COMP', 'sedan', 5], ['ZS', 'CSUV', 'suv', 5], ['HS', 'CSUV', 'suv', 5], ['RX5', 'CSUV', 'suv', 5], ['MG4 EV', 'EV', 'hatchback', 5, 'electric']],
  Mini: [['Cooper', 'COMP', 'hatchback', 4], ['Cooper Convertible', 'CONV', 'convertible', 4], ['Countryman', 'CSUV', 'crossover', 5]],
  Mitsubishi: [['Mirage', 'ECON', 'hatchback', 5], ['Mirage G4', 'ECON', 'sedan', 5], ['Attrage', 'ECON', 'sedan', 5], ['Outlander Sport', 'CSUV', 'crossover', 5], ['Eclipse Cross', 'CSUV', 'suv', 5], ['Outlander', 'MSUV', 'suv', 7], ['Pajero', 'MSUV', 'suv', 7], ['L200', 'PICK', 'pickup', 5, 'diesel']],
  Nissan: [['Versa', 'COMP', 'sedan', 5], ['Sunny', 'COMP', 'sedan', 5], ['Sentra', 'MID', 'sedan', 5], ['Altima', 'FULL', 'sedan', 5], ['Maxima', 'PREM', 'sedan', 5], ['Kicks', 'CSUV', 'crossover', 5], ['Rogue', 'CSUV', 'suv', 5], ['X-Trail', 'CSUV', 'suv', 7], ['Murano', 'MSUV', 'suv', 5], ['Pathfinder', 'MSUV', 'suv', 8], ['Armada', 'FSUV', 'suv', 8], ['Patrol', 'FSUV', 'suv', 8], ['Frontier', 'PICK', 'pickup', 5], ['Titan', 'PICK', 'pickup', 5], ['Leaf', 'EV', 'hatchback', 5, 'electric'], ['Ariya', 'EV', 'suv', 5, 'electric'], ['Z', 'SPORT', 'coupe', 2], ['Urvan', 'VAN', 'van', 14, 'diesel']],
  Peugeot: [['208', 'ECON', 'hatchback', 5], ['2008', 'CSUV', 'crossover', 5], ['3008', 'CSUV', 'suv', 5], ['5008', 'MSUV', 'suv', 7], ['508', 'FULL', 'sedan', 5]],
  Polestar: [['Polestar 2', 'EV', 'sedan', 5, 'electric'], ['Polestar 3', 'EV', 'suv', 5, 'electric'], ['Polestar 4', 'EV', 'suv', 5, 'electric']],
  Porsche: [['718 Cayman', 'SPORT', 'coupe', 2], ['718 Boxster', 'SPORT', 'convertible', 2], ['911 Carrera', 'SPORT', 'coupe', 4], ['911 Cabriolet', 'SPORT', 'convertible', 4], ['911 Turbo S', 'EXOTIC', 'coupe', 4], ['Panamera', 'LUX', 'sedan', 4], ['Taycan', 'EV', 'sedan', 4, 'electric'], ['Macan', 'PSUV', 'suv', 5], ['Macan Electric', 'EV', 'suv', 5, 'electric'], ['Cayenne', 'LSUV', 'suv', 5], ['Cayenne Coupe', 'LSUV', 'suv', 5]],
  Ram: [['1500', 'PICK', 'pickup', 5], ['2500', 'PICK', 'pickup', 5, 'diesel'], ['ProMaster City', 'MINI', 'van', 5]],
  Renault: [['Clio', 'ECON', 'hatchback', 5], ['Megane', 'MID', 'sedan', 5], ['Duster', 'CSUV', 'suv', 5], ['Koleos', 'MSUV', 'suv', 5]],
  'Rolls-Royce': [['Ghost', 'ULUX', 'sedan', 5], ['Phantom', 'ULUX', 'sedan', 5], ['Cullinan', 'ULUX', 'suv', 5], ['Spectre', 'ULUX', 'coupe', 4, 'electric'], ['Dawn', 'ULUX', 'convertible', 4], ['Wraith', 'ULUX', 'coupe', 4]],
  Rivian: [['R1T', 'EV', 'pickup', 5, 'electric'], ['R1S', 'EV', 'suv', 7, 'electric'], ['R2', 'EV', 'suv', 5, 'electric']],
  Skoda: [['Octavia', 'MID', 'sedan', 5], ['Superb', 'FULL', 'sedan', 5], ['Kodiaq', 'MSUV', 'suv', 7], ['Karoq', 'CSUV', 'suv', 5]],
  Subaru: [['Impreza', 'MID', 'hatchback', 5], ['Legacy', 'FULL', 'sedan', 5], ['Crosstrek', 'CSUV', 'crossover', 5], ['Forester', 'CSUV', 'suv', 5], ['Outback', 'MSUV', 'wagon', 5], ['Ascent', 'MSUV', 'suv', 8], ['WRX', 'SPORT', 'sedan', 5], ['BRZ', 'SPORT', 'coupe', 4], ['Solterra', 'EV', 'suv', 5, 'electric']],
  Suzuki: [['Swift', 'ECON', 'hatchback', 5], ['Dzire', 'ECON', 'sedan', 5], ['Ciaz', 'COMP', 'sedan', 5], ['Vitara', 'CSUV', 'suv', 5], ['Jimny', 'CSUV', 'suv', 4]],
  Tesla: [['Model 3', 'EV', 'sedan', 5, 'electric'], ['Model Y', 'EV', 'suv', 5, 'electric'], ['Model S', 'EV', 'sedan', 5, 'electric'], ['Model X', 'EV', 'suv', 7, 'electric'], ['Cybertruck', 'EV', 'pickup', 5, 'electric']],
  Toyota: [['Yaris', 'ECON', 'hatchback', 5], ['Corolla', 'MID', 'sedan', 5], ['Corolla Hybrid', 'MID', 'sedan', 5, 'hybrid'], ['Corolla Cross', 'CSUV', 'crossover', 5], ['Prius', 'MID', 'hatchback', 5, 'hybrid'], ['Camry', 'FULL', 'sedan', 5, 'hybrid'], ['Crown', 'PREM', 'sedan', 5, 'hybrid'], ['GR86', 'SPORT', 'coupe', 4], ['GR Supra', 'SPORT', 'coupe', 2], ['C-HR', 'CSUV', 'crossover', 5], ['RAV4', 'CSUV', 'suv', 5], ['RAV4 Hybrid', 'CSUV', 'suv', 5, 'hybrid'], ['bZ4X', 'EV', 'suv', 5, 'electric'], ['Venza', 'MSUV', 'suv', 5, 'hybrid'], ['Highlander', 'MSUV', 'suv', 8], ['Grand Highlander', 'MSUV', 'suv', 8, 'hybrid'], ['4Runner', 'MSUV', 'suv', 7], ['Fortuner', 'MSUV', 'suv', 7], ['Prado', 'FSUV', 'suv', 7], ['Land Cruiser', 'FSUV', 'suv', 7], ['Sequoia', 'FSUV', 'suv', 8, 'hybrid'], ['Sienna', 'MINI', 'minivan', 8, 'hybrid'], ['Tacoma', 'PICK', 'pickup', 5], ['Tundra', 'PICK', 'pickup', 5], ['Hilux', 'PICK', 'pickup', 5, 'diesel'], ['Hiace', 'VAN', 'van', 13]],
  Volkswagen: [['Jetta', 'STD', 'sedan', 5], ['Golf', 'MID', 'hatchback', 5], ['Golf GTI', 'SPORT', 'hatchback', 5], ['Passat', 'FULL', 'sedan', 5], ['Arteon', 'PREM', 'sedan', 5], ['Taos', 'CSUV', 'suv', 5], ['Tiguan', 'CSUV', 'suv', 7], ['Atlas Cross Sport', 'MSUV', 'suv', 5], ['Atlas', 'MSUV', 'suv', 7], ['ID.4', 'EV', 'suv', 5, 'electric'], ['ID. Buzz', 'EV', 'van', 7, 'electric'], ['Teramont', 'MSUV', 'suv', 7]],
  Volvo: [['S60', 'LUX', 'sedan', 5], ['S90', 'LUX', 'sedan', 5], ['V60 Cross Country', 'PREM', 'wagon', 5], ['XC40', 'CSUV', 'suv', 5], ['EX30', 'EV', 'suv', 5, 'electric'], ['EX40', 'EV', 'suv', 5, 'electric'], ['XC60', 'PSUV', 'suv', 5], ['XC90', 'PSUV', 'suv', 7], ['EX90', 'EV', 'suv', 7, 'electric']],
};

export const CAR_CATALOG: readonly CatalogModel[] = Object.entries(MAKES).flatMap(([make, rows]) =>
  rows.map(([model, classCode, body, seats, fuel]) => ({ make, model, classCode, body, seats, fuel: fuel ?? 'petrol' })),
);

export const CATALOG_MAKES: readonly string[] = Object.keys(MAKES).sort((a, b) => a.localeCompare(b));

export function modelsOf(make: string): CatalogModel[] {
  const m = make.trim().toLowerCase();
  return CAR_CATALOG.filter((x) => x.make.toLowerCase() === m);
}

/** The catalog entry for a make and model, matched loosely (case, spaces, hyphens). */
export function findCatalogModel(make: string, model: string): CatalogModel | null {
  const norm = (s: string) => s.toLowerCase().replace(/[\s-]+/g, '');
  const mk = norm(make);
  const md = norm(model);
  return CAR_CATALOG.find((x) => norm(x.make) === mk && norm(x.model) === md) ?? null;
}

export const catalogClass = (code: string) => RENTAL_CLASSES.find((c) => c.code === code) ?? null;
