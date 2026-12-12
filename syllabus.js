// The starting list of chapters and subtopics for each subject (JEE Main + JEE Advanced).
// The central team can add, rename or delete chapters and subtopics in the portal; their list is kept in settings
// ("syllabus") and this file is only used until they change something.
// Each chapter is [name, [subtopics]], in teaching order. Chapter names follow the institute's own chapter folders
// for Class 11 and Class 12 in Physics, Chemistry and Maths.
"use strict";

const PHYSICS = [
  ["Mathematical Tools", ["Scalars and vectors", "Addition and resolution of vectors", "Dot product", "Cross product", "Differentiation in physics", "Integration in physics", "Graphs of common functions"]],
  ["Unit & Dimension", ["SI units and standards", "Dimensions of physical quantities", "Dimensional analysis and its uses"]],
  ["Errors in Measurement and Significant Figures", ["Significant figures and rounding off", "Errors in measurement", "Propagation of errors", "Vernier callipers", "Screw gauge"]],
  ["Rectilinear Motion", ["Distance, displacement, speed and velocity", "Uniformly accelerated motion", "Motion under gravity", "Variable acceleration (calculus based)", "Motion graphs (x-t, v-t, a-t)"]],
  ["Projectile Motion", ["Velocity and acceleration in two dimensions", "Projectile motion (ground to ground)", "Horizontal projection and projection from a height", "Projectile on an inclined plane", "Equation of trajectory"]],
  ["Relative Motion", ["Relative motion in one dimension", "Relative velocity in two dimensions", "River-boat and rain-man problems"]],
  ["Newton's Laws of Motion", ["Newton's laws and free body diagrams", "Equilibrium of a particle", "Strings, tension and pulleys", "Constraint relations", "Spring force and spring balance", "Pseudo force and non-inertial frames", "Wedge and inclined plane problems"]],
  ["Friction", ["Static and kinetic friction", "Block on block problems"]],
  ["Circular Motion", ["Kinematics of circular motion", "Dynamics of circular motion", "Banking of roads and conical pendulum", "Motion in a vertical circle"]],
  ["Work, Power & Energy", ["Work done by a constant force", "Work done by a variable force", "Work-energy theorem", "Conservative forces and potential energy", "Conservation of mechanical energy", "Spring potential energy", "Power", "Potential energy curves and equilibrium"]],
  ["Center of Mass", ["Centre of mass of particles", "Centre of mass of continuous bodies", "Motion of the centre of mass", "Conservation of linear momentum", "Impulse", "Elastic collisions in one dimension", "Inelastic collisions and coefficient of restitution", "Oblique collisions", "Variable mass systems and rockets"]],
  ["Rigid Body Dynamics", ["Rotational kinematics", "Moment of inertia of standard bodies", "Parallel and perpendicular axis theorems", "Torque and equilibrium of rigid bodies", "Rotational dynamics (torque = I alpha)", "Angular momentum and its conservation", "Angular impulse", "Rotational kinetic energy and work", "Rolling without slipping", "Rolling with slipping and role of friction", "Rolling on an inclined plane", "Collisions involving rotation", "Toppling"]],
  ["Gravitation", ["Newton's law of gravitation", "Acceleration due to gravity and its variation", "Gravitational field", "Gravitational potential and potential energy", "Field and potential of shells and spheres", "Escape speed", "Orbital motion and satellites", "Energy of satellites", "Kepler's laws"]],
  ["Simple Harmonic Motion", ["Periodic motion and SHM equation", "Phase and phase difference", "Velocity and acceleration in SHM", "Energy in SHM", "Spring-mass systems", "Springs in series and parallel", "Simple pendulum", "Physical and torsional pendulum", "Oscillations of floating bodies and liquid columns", "Superposition of SHMs", "Damped and forced oscillations, resonance", "Simple pendulum experiment"]],
  ["Elasticity and Viscosity", ["Stress and strain", "Hooke's law and Young's modulus", "Bulk modulus and shear modulus", "Poisson's ratio", "Elastic potential energy", "Thermal stress", "Stress-strain curve", "Viscosity, Stokes' law and terminal velocity", "Reynolds number", "Young's modulus by Searle's method", "Viscosity by terminal velocity"]],
  ["Surface Tension", ["Surface tension and surface energy", "Excess pressure in drops and bubbles", "Angle of contact and capillary rise", "Surface tension by capillary rise"]],
  ["Fluid Mechanics", ["Pressure and Pascal's law", "Hydrostatic pressure and manometers", "Pressure in accelerating fluids", "Buoyancy and Archimedes' principle", "Floating bodies", "Equation of continuity", "Bernoulli's theorem and its applications", "Speed of efflux (Torricelli)"]],
  ["Calorimetry & Thermal Expansion", ["Temperature and thermometers", "Thermal expansion", "Calorimetry and specific heat", "Change of state and latent heat", "Specific heat by method of mixtures"]],
  ["Heat Transfer", ["Conduction", "Convection", "Radiation and Stefan's law", "Wien's displacement law", "Newton's law of cooling", "Kirchhoff's law and black body radiation"]],
  ["KTG & Thermodynamics", ["Ideal gas equation and gas laws", "Pressure of an ideal gas", "Kinetic interpretation of temperature", "RMS, average and most probable speeds", "Degrees of freedom and equipartition", "Specific heats of gases", "Specific heats of gas mixtures", "Mean free path", "Zeroth law and thermal equilibrium", "Internal energy, heat and work", "First law of thermodynamics", "Isothermal and adiabatic processes", "Isobaric and isochoric processes", "Polytropic processes", "Cyclic processes and PV diagrams", "Heat engines and efficiency", "Carnot engine", "Refrigerators and heat pumps", "Second law and entropy"]],
  ["Wave on a string", ["Wave equation and wave parameters", "Speed of a wave on a string", "Energy and intensity of waves", "Superposition and interference", "Reflection and transmission of waves", "Standing waves on strings"]],
  ["Sound Waves", ["Speed of sound", "Open and closed organ pipes", "Resonance column", "Beats", "Doppler effect", "Loudness and decibels", "Speed of sound by resonance tube"]],
  ["Electrostatics", ["Charge and its properties", "Coulomb's law", "Superposition of electric forces", "Electric field of point charges", "Field of continuous charges (rod, ring, disc)", "Electric field lines", "Electric dipole: field, torque and energy", "Electric flux", "Gauss's law", "Applications of Gauss's law", "Motion of a charge in an electric field", "Electric potential and potential difference", "Potential of continuous charge distributions", "Relation between field and potential", "Equipotential surfaces", "Potential energy of a system of charges", "Potential due to a dipole", "Conductors and electrostatic shielding", "Charged conductors connected together"]],
  ["Capacitance", ["Capacitance and parallel plate capacitor", "Spherical and cylindrical capacitors", "Capacitors in series and parallel", "Energy stored and energy density", "Dielectrics and polarisation", "Partially filled dielectrics", "Force between capacitor plates", "Charge sharing and heat loss", "Capacitor circuits with Kirchhoff's laws", "RC circuits: charging and discharging"]],
  ["Current Electricity", ["Electric current and drift velocity", "Ohm's law, resistivity and conductivity", "Temperature dependence of resistance", "Colour code of resistors", "Resistors in series and parallel", "Equivalent resistance of complex networks", "EMF, internal resistance and terminal voltage", "Combination of cells", "Kirchhoff's laws", "Wheatstone bridge and meter bridge", "Potentiometer", "Electrical power and heating", "Resistivity by meter bridge", "Ohm's law experiment"]],
  ["EMF", ["Magnetic force on a moving charge", "Circular and helical motion in a magnetic field", "Motion in combined electric and magnetic fields", "Cyclotron and velocity selector", "Force on a current-carrying conductor", "Biot-Savart law", "Field of a straight wire, arc and loop", "Ampere's circuital law", "Solenoid and toroid", "Force between parallel currents", "Magnetic moment and torque on a current loop", "Moving coil galvanometer", "Conversion to ammeter and voltmeter", "Galvanometer resistance by half deflection", "Bar magnet and magnetic field lines", "Magnetic dipole in a uniform field", "Earth's magnetism", "Magnetisation, intensity and susceptibility", "Dia, para and ferromagnetism", "Hysteresis", "Gauss's law for magnetism"]],
  ["EMI", ["Magnetic flux and Faraday's law", "Lenz's law", "Motional EMF", "EMF in rotating rods and discs", "Induced electric field", "Eddy currents", "Self inductance", "Mutual inductance", "Energy stored in an inductor", "LR circuits: growth and decay", "LC oscillations"]],
  ["Alternating Current", ["Peak, average and RMS values", "Phasors", "Pure R, L and C circuits", "Series LCR circuit and impedance", "Resonance and quality factor", "Power in AC circuits and power factor", "Wattless current and choke coil", "AC generator", "Transformers"]],
  ["EM Waves", ["Displacement current", "Properties of electromagnetic waves", "Energy, intensity and momentum of EM waves", "Radiation pressure", "Electromagnetic spectrum"]],
  ["Geometrical Optics", ["Reflection and plane mirrors", "Spherical mirrors", "Refraction and Snell's law", "Apparent depth and shift", "Total internal reflection", "Refraction at spherical surfaces", "Thin lenses and lens maker's formula", "Combination of lenses and mirrors", "Silvered lenses", "Prism and deviation", "Dispersion and chromatic aberration", "Human eye and its defects", "Microscopes", "Telescopes", "Focal length of mirrors and lenses", "Prism: i-d curve", "Refractive index by travelling microscope"]],
  ["Wave Optics", ["Huygens' principle", "Coherent sources and interference", "Young's double slit experiment", "Intensity in interference", "YDSE with a slab or shifted source", "Thin film interference", "Diffraction at a single slit", "Resolving power", "Polarisation, Malus's law and Brewster's law"]],
  ["Modern Physics", ["Photon and its properties", "Photoelectric effect", "Einstein's equation and photoelectric graphs", "Photon momentum and force of light", "de Broglie wavelength", "Davisson-Germer experiment", "Rutherford model and alpha scattering", "Bohr model of the hydrogen atom", "Energy levels and spectral series", "Hydrogen-like atoms", "Recoil and reduced mass", "Continuous and characteristic X-rays", "Moseley's law"]],
  ["Nuclear Physics", ["Size and density of the nucleus", "Mass defect and binding energy", "Radioactivity and the decay law", "Half-life and mean life", "Alpha, beta and gamma decay", "Successive decays", "Nuclear reactions and Q value", "Nuclear fission and fusion"]],
  ["Solids and Semiconductor Devices", ["Energy bands in solids", "Intrinsic and extrinsic semiconductors", "p-n junction diode", "Diode circuits and rectifiers", "Zener diode", "LED, photodiode and solar cell", "Transistor basics", "Logic gates", "Diode and Zener characteristics"]],
  ["Principle of Communication", ["Elements of a communication system", "Bandwidth of signals and transmission media", "Propagation of EM waves (ground, sky and space wave)", "Need for modulation", "Amplitude modulation", "Production and detection of an AM wave"]],
];

const CHEMISTRY = [
  ["Introduction to Chemistry", ["Matter and its classification", "Units, significant figures and dimensional analysis", "Laws of chemical combination", "Atomic and molecular mass"]],
  ["Basic Inorganic Nomenclature", ["Symbols, valency and radicals", "Writing chemical formulae", "Naming acids, bases and salts", "Balancing chemical equations", "Types of chemical reactions"]],
  ["Mole Concept", ["Mole concept and molar mass", "Percentage composition, empirical and molecular formula", "Stoichiometry and limiting reagent", "Concentration terms", "Gaseous stoichiometry (eudiometry)", "Oxidation number", "Types of redox reactions", "Balancing redox equations"]],
  ["Atomic Structure & Nuclear Chemistry", ["Discovery of subatomic particles", "Thomson and Rutherford models", "Electromagnetic radiation and photoelectric effect", "Bohr model and hydrogen spectrum", "Dual nature and de Broglie relation", "Heisenberg uncertainty principle", "Quantum mechanical model and Schrodinger equation", "Quantum numbers", "Shapes of orbitals and nodes", "Aufbau, Pauli and Hund's rules", "Electronic configuration and stability", "Isotopes, isobars and nuclear stability", "Radioactive decay and half-life", "Nuclear reactions, fission and fusion"]],
  ["Periodic Table & Periodicity", ["Modern periodic table", "Atomic and ionic radii", "Ionisation enthalpy", "Electron gain enthalpy", "Electronegativity", "Periodic trends in chemical properties", "Valency and oxidation states"]],
  ["Chemical Bonding", ["Ionic bond and lattice energy", "Covalent bond and Lewis structures", "Formal charge", "Fajans' rules", "VSEPR theory and shapes of molecules", "Hybridisation", "Valence bond theory", "Molecular orbital theory", "Bond order, length and angle", "Dipole moment", "Resonance", "Back bonding and bridge bonding", "Hydrogen bonding", "Intermolecular forces"]],
  ["Ideal Gases", ["Gas laws and ideal gas equation", "Dalton's law of partial pressures", "Graham's law of diffusion", "Kinetic theory of gases", "Molecular speeds"]],
  ["Real Gases", ["Real gases and van der Waals equation", "Compressibility factor", "Critical constants and liquefaction", "Liquid state: vapour pressure, surface tension, viscosity"]],
  ["Thermodynamics & Thermochemistry", ["System, surroundings and state functions", "First law, internal energy and enthalpy", "Work in different processes", "Heat capacity", "Enthalpies of reactions", "Hess's law", "Bond enthalpy", "Lattice enthalpy and Born-Haber cycle", "Entropy and the second law", "Gibbs energy and spontaneity", "Gibbs energy and equilibrium constant", "Third law of thermodynamics"]],
  ["Chemical Equilibrium", ["Law of mass action, Kc and Kp", "Relation between Kp and Kc", "Reaction quotient and direction of reaction", "Degree of dissociation and vapour density", "Le Chatelier's principle", "Heterogeneous equilibria", "Simultaneous equilibria"]],
  ["Ionic Equilibrium (Elementary)", ["Concepts of acids and bases", "Ionisation of water and pH", "Weak acids and weak bases", "Polyprotic acids", "Common ion effect"]],
  ["Ionic Equilibrium (Advanced)", ["Salt hydrolysis", "Buffer solutions", "Acid-base titrations and indicators", "Solubility product", "Precipitation and selective precipitation"]],
  ["s-Block Elements", ["Group 1: general properties", "Group 2: general properties", "Anomalous behaviour and diagonal relationship", "Compounds of sodium", "Compounds of calcium and magnesium", "Solubility and thermal stability trends", "Position and isotopes of hydrogen", "Preparation and properties of hydrogen", "Hydrides", "Water and hardness of water", "Hydrogen peroxide", "Heavy water"]],
  ["p-Block Elements (Boron and Carbon Family)", ["Group 13: trends", "Boron and its compounds", "Aluminium and its compounds", "Group 14: trends", "Allotropes of carbon", "Oxides of carbon", "Silicon and its compounds"]],
  ["Environmental Chemistry", ["Air pollution", "Greenhouse effect and global warming", "Acid rain and smog", "Ozone layer depletion", "Water pollution", "Soil pollution", "Green chemistry"]],
  ["ABC (All Basic Concepts of Organic Chemistry)", ["Classification of organic compounds", "Functional groups and homologous series", "Representation of organic molecules", "Hybridisation and bond parameters in organic molecules", "Bond fission: homolytic and heterolytic"]],
  ["IUPAC Nomenclature and Structural Isomerism", ["IUPAC nomenclature", "Structural isomerism", "Degree of unsaturation", "Counting structural isomers"]],
  ["General Organic Chemistry (GOC)-I", ["Inductive effect", "Resonance and mesomeric effect", "Hyperconjugation", "Electromeric effect", "Carbocations, carbanions, free radicals and carbenes"]],
  ["General Organic Chemistry (GOC)-II", ["Acidic strength", "Basic strength", "Aromaticity", "Tautomerism", "Electrophiles, nucleophiles and types of reactions"]],
  ["Structural Identification & POC", ["Methods of purification", "Chromatography", "Detection of elements (Lassaigne's test)", "Quantitative estimation of elements", "Tests for functional groups", "Distinguishing tests between compounds"]],
  ["Solid State", ["Crystalline and amorphous solids", "Unit cells and crystal lattices", "Packing efficiency", "Density of a unit cell", "Voids and radius ratio", "Ionic crystal structures", "Defects in solids", "Electrical and magnetic properties of solids"]],
  ["Solution & Colligative Properties", ["Types of solutions and concentration", "Solubility and Henry's law", "Raoult's law and vapour pressure", "Ideal and non-ideal solutions, azeotropes", "Relative lowering of vapour pressure", "Elevation of boiling point", "Depression of freezing point", "Osmotic pressure", "Van't Hoff factor and abnormal molar mass"]],
  ["Equivalent Concept & Titration", ["Equivalent concept and normality", "Redox titrations and n-factor", "Acid-base titrations and indicators", "Back titration and double titration", "Iodometric and iodimetric titrations", "Volume strength of H2O2 and hardness of water"]],
  ["Electrochemistry", ["Electrochemical cells and cell notation", "Standard electrode potential", "Nernst equation", "Gibbs energy and EMF", "Concentration cells", "Electrolysis and Faraday's laws", "Conductance and molar conductivity", "Kohlrausch's law", "Batteries and fuel cells", "Corrosion"]],
  ["Chemical Kinetics", ["Rate of reaction and rate law", "Order and molecularity", "Zero order reactions", "First order reactions and half-life", "Second order and pseudo first order reactions", "Methods to find order", "Arrhenius equation and temperature dependence", "Collision theory and catalysts", "Parallel and consecutive reactions"]],
  ["Surface Chemistry", ["Adsorption and its types", "Adsorption isotherms", "Catalysis", "Colloids and their classification", "Preparation and properties of colloids", "Coagulation and Hardy-Schulze rule", "Emulsions"]],
  ["Metallurgy", ["Occurrence and concentration of ores", "Roasting and calcination", "Reduction and Ellingham diagram", "Refining of metals", "Extraction of iron, copper, zinc and aluminium"]],
  ["p-Block Elements (N & O Family)", ["Group 15: trends", "Nitrogen and ammonia", "Oxides and oxoacids of nitrogen", "Phosphorus, its halides and oxoacids", "Group 16: trends", "Oxygen, ozone and oxides", "Sulphur, its oxides and oxoacids"]],
  ["p-Block Elements (Halogen & Noble Gases)", ["Group 17: trends", "Halogens and their compounds", "Interhalogens and oxoacids of halogens", "Group 18: noble gases and xenon compounds"]],
  ["d & f-Block Elements & Their Important Compounds", ["General properties of transition elements", "Oxidation states and electrode potentials", "Magnetic properties and colour", "Catalytic properties, interstitial compounds and alloys", "Potassium dichromate", "Potassium permanganate", "Lanthanoids and lanthanoid contraction", "Actinoids"]],
  ["Coordination Compounds", ["Werner's theory and terminology", "IUPAC nomenclature", "Structural isomerism", "Stereoisomerism", "Valence bond theory", "Crystal field theory", "Colour and magnetic properties", "Stability of complexes", "EAN rule", "Organometallics and applications"]],
  ["Qualitative Analysis (CATION)", ["Dry tests, flame test and borax bead", "Group analysis of cations", "Confirmatory tests"]],
  ["Qualitative Analysis (ANION)", ["Tests for anions", "Anions with dilute H2SO4", "Anions with concentrated H2SO4", "Sulphate, phosphate and borate tests"]],
  ["Stereoisomerism", ["Geometrical isomerism", "Optical isomerism and chirality", "R/S and E/Z nomenclature", "Fischer and Newman projections", "Conformations of alkanes and cyclohexane", "Counting stereoisomers"]],
  ["General Organic Chemistry (GOC)-III", ["Solvents: polar protic, polar aprotic and non-polar", "Nucleophilicity versus basicity", "Leaving group ability", "Ambident nucleophiles", "Rearrangement reactions"]],
  ["Organic Reaction Mechanism (ORM)-I", ["Reactions of acidic hydrogen (Na, NaHCO3, NaH)", "Acidity of alkynes", "Nucleophilic addition reactions", "Grignard reagent", "Nucleophilic acyl substitution", "Esterification and hydrolysis of acid derivatives"]],
  ["Organic Reaction Mechanism (ORM)-II", ["Electrophilic aromatic substitution", "Directive influence of substituents", "Friedel-Crafts alkylation and acylation", "Alkanes: preparation and properties", "Free radical halogenation", "Allylic and benzylic substitution (NBS)", "Peroxide effect (anti-Markovnikov addition)", "Electrophilic addition to alkenes", "Hydration: oxymercuration and hydroboration", "Electrophilic addition to alkynes", "Addition to conjugated dienes"]],
  ["Organic Reaction Mechanism (ORM)-III", ["SN1 and SN2 reactions", "SNi reaction", "Preparation of haloalkanes", "Polyhalogen compounds", "Preparation of alcohols", "Reactions of alcohols", "Preparation of ethers", "Reactions of ethers"]],
  ["Organic Reaction Mechanism (ORM)-IV", ["Elimination reactions (E1, E2)", "E1cB reaction", "Saytzeff and Hofmann products", "Substitution versus elimination", "Alkenes: preparation", "Alkynes: preparation and properties", "Alpha elimination and carbenes"]],
  ["Reduction, Oxidation and Hydrolysis", ["Reducing agents", "Catalytic hydrogenation", "Oxidising agents", "Ozonolysis and oxidation of alkenes", "Oxidation and reduction reactions", "Hydrolysis reactions", "Multi-step conversions"]],
  ["Aromatic Compounds", ["Benzene and aromatic hydrocarbons", "Haloarenes: preparation and reactions", "Nucleophilic aromatic substitution", "Preparation of phenols", "Acidity of phenols", "Reactions of phenols", "Preparation of amines", "Basicity of amines", "Reactions of amines", "Tests to distinguish amines", "Diazonium salts and their reactions", "Nitro compounds, cyanides and isocyanides"]],
  ["Carbonyl Compounds (Aldehydes & Ketones) & Carboxylic Acids", ["Preparation of aldehydes and ketones", "Aldol condensation", "Cannizzaro reaction", "Tests for aldehydes and ketones", "Other named reactions", "Preparation of carboxylic acids", "Acidity of carboxylic acids", "Reactions of carboxylic acids", "Acid derivatives and their interconversion", "Named reactions"]],
  ["Physical Properties & POC-II", ["Boiling point, melting point and solubility of organic compounds", "Dipole moment of organic compounds", "Tests to distinguish alcohols", "Identifying unknown compounds"]],
  ["Biomolecules", ["Carbohydrates: classification", "Glucose and fructose structure", "Disaccharides and polysaccharides", "Amino acids and proteins", "Enzymes", "Vitamins and hormones", "Nucleic acids"]],
  ["Polymers", ["Classification of polymers", "Addition and condensation polymerisation", "Important polymers and their uses", "Natural and synthetic rubber", "Biodegradable polymers"]],
  ["Chemistry in Everyday Life", ["Drugs and medicines", "Soaps and detergents", "Chemicals in food"]],
];

const MATHEMATICS = [
  ["Fundamentals of Mathematics-I", ["Number system and intervals", "Indices and logarithms", "Modulus equations and inequalities", "Rational inequalities (wavy curve method)", "Equations with greatest integer function"]],
  ["Fundamentals of Mathematics-II", ["Sets and their representation", "Subsets and power set", "Operations on sets and Venn diagrams", "Counting with sets"]],
  ["Quadratic Equation", ["Roots and nature of roots", "Sum and product of roots", "Forming equations from roots", "Common roots", "Location of roots", "Range of a quadratic expression", "Equations reducible to quadratics", "Higher degree equations and Vieta's relations"]],
  ["Sequence and Series", ["Arithmetic progression", "Geometric progression", "Harmonic progression", "AM-GM-HM inequalities", "Arithmetico-geometric series", "Sums of n, n squared and n cubed", "Method of differences and telescoping", "Infinite geometric series"]],
  ["Trigonometry", ["Angles and trigonometric ratios", "Compound angles", "Multiple and sub-multiple angles", "Sum and product formulae", "Conditional identities", "Range of trigonometric expressions", "Series of trigonometric terms", "Trigonometric equations: general solutions", "Trigonometric equations: solutions in a given interval", "Trigonometric equations: trigonometric inequalities"]],
  ["Solution of Triangle", ["Sine and cosine rules", "Projection formula", "Half-angle formulae", "Area, circumradius and inradius", "Excircles and centres of a triangle", "Heights and distances"]],
  ["Straight Line", ["Distance and section formula", "Locus", "Slope and angle between lines", "Forms of the equation of a line", "Distance of a point from a line", "Angle bisectors", "Family of lines", "Centroid, incentre, orthocentre and circumcentre", "Image and reflection of a point", "Pair of straight lines", "Shifting of origin"]],
  ["Circle", ["Equations of a circle", "Position of a point and a line", "Tangents and normals", "Chord of contact, pole and polar", "Chord with a given midpoint", "Family of circles", "Two circles and common tangents", "Orthogonal circles and radical axis", "Director circle"]],
  ["Conic Section", ["Standard forms of a parabola", "Parabola: parametric form", "Tangents to a parabola", "Normals to a parabola", "Parabola: focal chords and chord properties", "Parabola: chord of contact and pole-polar", "Standard equation of an ellipse", "Ellipse: parametric form and auxiliary circle", "Tangents to an ellipse", "Normals to an ellipse", "Ellipse: director circle and chord of contact", "Properties of an ellipse", "Standard equation of a hyperbola", "Conjugate and rectangular hyperbola", "Hyperbola: asymptotes", "Tangents and normals to a hyperbola", "Properties of a hyperbola"]],
  ["Permutation & Combination", ["Fundamental principle of counting", "Permutations", "Circular permutations", "Combinations", "Identical objects and repetition", "Distribution and grouping", "Number of integer solutions", "Derangements", "Rank of a word", "Geometric counting"]],
  ["Binomial Theorem", ["Binomial expansion and general term", "Middle term and specific terms", "Greatest term and greatest coefficient", "Properties of binomial coefficients", "Sums involving binomial coefficients", "Multinomial theorem", "Binomial theorem for any index", "Divisibility and remainders"]],
  ["Statistics", ["Mean, median and mode", "Mean deviation", "Variance and standard deviation", "Combined mean and variance", "Effect of change of origin and scale"]],
  ["Mathematical Reasoning", ["Statements and their negation", "Compound statements and connectives", "Truth tables", "Implication, converse and contrapositive", "Tautology and contradiction", "Quantifiers", "Validating statements"]],
  ["Relations, Functions & ITF", ["Types of relations", "Equivalence relations", "Domain, codomain and range", "One-one and onto functions", "Composition of functions", "Inverse of a function", "Even, odd and periodic functions", "Greatest integer, fractional part and modulus functions", "Graphs and transformations", "Functional equations", "Number of functions", "Inverse trigonometric functions: domain, range and graphs", "Inverse trigonometric functions: properties and identities", "Inverse trigonometric functions: sum and difference formulae", "Inverse trigonometric functions: equations with inverse functions", "Inverse trigonometric functions: series with inverse functions"]],
  ["Matrices and Determinants", ["Types of matrices and algebra", "Transpose, symmetric and skew-symmetric matrices", "Adjoint and inverse", "Elementary row operations", "Orthogonal, idempotent and nilpotent matrices", "Matrix equations", "Characteristic equation and Cayley-Hamilton theorem", "Evaluation and properties", "Minors and cofactors", "Area of a triangle", "System of linear equations (Cramer's rule)", "Consistency of linear systems", "Differentiation and integration of determinants"]],
  ["Limits, Continuity & Differentiability (LCD)", ["Left and right limits", "Indeterminate forms and standard limits", "L'Hopital's rule", "Limits using series expansion", "One to the power infinity form", "Limits with greatest integer and modulus", "Continuity at a point", "Types of discontinuity", "Differentiability at a point", "Continuity and differentiability of piecewise functions", "Intermediate value theorem"]],
  ["Methods of Differentiation", ["Rules of differentiation", "Chain rule", "Implicit differentiation", "Logarithmic differentiation", "Parametric differentiation", "Higher order derivatives", "Derivative of inverse functions"]],
  ["Application of Derivatives", ["Tangents and normals", "Rate of change", "Increasing and decreasing functions", "Maxima and minima", "Rolle's theorem and mean value theorem", "Approximations", "Concavity and points of inflection", "Inequalities using monotonicity"]],
  ["Indefinite Integration", ["Standard integrals", "Integration by substitution", "Integration by parts", "Partial fractions", "Integrals of trigonometric functions", "Integrals of irrational functions", "Special forms such as e^x[f(x) + f'(x)]", "Reduction formulae"]],
  ["Definite Integration", ["Fundamental theorem of calculus", "Properties of definite integrals", "Limit of a sum (Riemann sums)", "Leibniz rule", "Integrals with modulus and greatest integer", "Periodic functions", "Wallis formula and reduction", "Estimation and inequalities", "Area between a curve and the axes", "Area between two curves", "Curve sketching for area"]],
  ["Differential Equation", ["Order and degree", "Formation of differential equations", "Variable separable form", "Homogeneous equations", "Linear differential equations", "Bernoulli and exact equations", "Applications of differential equations"]],
  ["Vector and 3-D Geometry", ["Vector algebra and section formula", "Dot product", "Cross product", "Scalar triple product", "Vector triple product", "Linear dependence and coplanarity", "Projection and components", "Vector equations", "Direction cosines and direction ratios", "Equation of a line", "Equation of a plane", "Angle between lines and planes", "Distance of a point from a plane", "Shortest distance between lines", "Foot of perpendicular and image", "Intersection of a line and a plane", "Family of planes"]],
  ["Complex Numbers", ["Algebra of complex numbers", "Modulus and argument", "Polar and Euler forms", "Conjugate and its properties", "De Moivre's theorem", "Cube roots of unity", "nth roots of unity", "Locus in the complex plane", "Rotation in the complex plane", "Triangle inequality"]],
  ["Probability", ["Classical probability", "Addition theorem", "Conditional probability", "Independent events", "Total probability and Bayes' theorem", "Random variables and probability distributions", "Mean and variance of a random variable", "Binomial distribution", "Geometric probability"]],
];

const pack = list => list.map(([chapter, topics]) => ({ chapter, topics: topics.slice() }));
function defaultSyllabus() {
  return { Physics: pack(PHYSICS), Chemistry: pack(CHEMISTRY), Mathematics: pack(MATHEMATICS) };
}

// five levels: 1 to 3 for JEE Main, 4 and 5 for JEE Advanced
const LEVELS = ["L1", "L2", "L3", "L4", "L5"];
const LEVEL_NAMES = { L1: "Foundation", L2: "Main Standard", L3: "Main Tough", L4: "Advanced Standard", L5: "Advanced Tough" };
const LEVEL_NOTES = {
  L1: "Direct formula or one concept, NCERT level. For first practice after a class.",
  L2: "Typical JEE Main question: one or two concepts, a few steps.",
  L3: "Harder JEE Main question: several concepts, longer working or a trap.",
  L4: "Typical JEE Advanced question. Every one-or-more-correct and paragraph question is at least this level.",
  L5: "Toughest JEE Advanced question: deep multi-concept problems for top rankers.",
};
// older names and loose spellings
const OLD = { easy: "L1", basic: "L1", foundation: "L1", medium: "L2", moderate: "L2", "main standard": "L2", standard: "L2",
  difficult: "L3", hard: "L3", tough: "L3", "main tough": "L3", "very hard": "L4", advanced: "L4", "advanced standard": "L4", "advanced tough": "L5" };
function levelOf(v) {
  const s = String(v == null ? "" : v).trim();
  if (LEVELS.includes(s.toUpperCase())) return s.toUpperCase();
  const m = /^(?:l|level|lvl)?\s*[-:]?\s*([1-5])\b/i.exec(s);
  if (m) return "L" + m[1];
  const low = s.toLowerCase().replace(/\s+/g, " ");
  if (OLD[low]) return OLD[low];
  const byName = LEVELS.find(l => LEVEL_NAMES[l].toLowerCase() === low);
  return byName || "L2";
}
// one-or-more-correct and paragraph (passage) questions are JEE Advanced: never below level 4
function fixLevel(level, qtype, qstyle) {
  const l = levelOf(level);
  return (qtype === "multi" || qstyle === "paragraph") && LEVELS.indexOf(l) < 3 ? "L4" : l;
}

// keep a list clean: names trimmed, no blanks or repeats (case ignored)
function cleanSyllabus(s) {
  const out = {};
  for (const [subj, chs] of Object.entries(s || {})) {
    const subject = String(subj).trim().slice(0, 40);
    if (!subject || !Array.isArray(chs)) continue;
    const seen = new Set();
    out[subject] = [];
    for (const c of chs) {
      const chapter = String((c && c.chapter) || "").trim().slice(0, 120);
      if (!chapter || seen.has(chapter.toLowerCase())) continue;
      seen.add(chapter.toLowerCase());
      const ts = new Set(), topics = [];
      for (const t of Array.isArray(c.topics) ? c.topics : []) { const x = String(t || "").trim().slice(0, 120); if (x && !ts.has(x.toLowerCase())) { ts.add(x.toLowerCase()); topics.push(x); } }
      out[subject].push({ chapter, topics });
    }
  }
  return out;
}
// find the list's own spelling of a subject, chapter and subtopic (case and spaces ignored); null where not in the list
const norm = x => String(x || "").toLowerCase().replace(/\s+/g, " ").trim();
// looser match: "_" or "and" for "&", punctuation and spaces ignored ("Solution _ Colligative Properties")
const loose = x => norm(x).replace(/([a-z])_s\b/g, "$1s").replace(/_/g, "&").replace(/\band\b/g, "&").replace(/[^a-z0-9&]+/g, "");
// short names too, when only one chapter has them: "ORM-I" for "Organic Reaction Mechanism (ORM)-I", "LCD" for "... (LCD)"
const shortNames = name => { const m = String(name).match(/^(.*?)\s*\(([^)]+)\)(.*)$/); return m ? [m[2] + m[3], m[1] + m[3]].map(loose).filter(Boolean) : []; };
function findChapter(list, name) {
  if (!name) return null;
  const n = norm(name), l = loose(name);
  const hit = list.find(c => norm(c.chapter) === n) || list.find(c => loose(c.chapter) === l);
  if (hit) return hit;
  const short = list.filter(c => shortNames(c.chapter).includes(l));
  return short.length === 1 ? short[0] : null;
}
const findTopic = (topics, name) => !name ? null : topics.find(t => norm(t) === norm(name)) || topics.find(t => loose(t) === loose(name)) || null;
function matchPlace(syl, subject, chapter, topic) {
  const sk = Object.keys(syl).find(k => norm(k) === norm(subject)) || (/^math/i.test(subject || "") ? Object.keys(syl).find(k => /^math/i.test(k)) : null);
  if (!sk) return { subject: null, chapter: null, topic: null };
  const ch = findChapter(syl[sk], chapter);
  const tp = ch ? findTopic(ch.topics, topic) : null;
  return { subject: sk, chapter: ch ? ch.chapter : null, topic: tp || null };
}

module.exports = { defaultSyllabus, cleanSyllabus, matchPlace, findChapter, findTopic, LEVELS, LEVEL_NAMES, LEVEL_NOTES, levelOf, fixLevel };
