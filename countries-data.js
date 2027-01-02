'use strict';

/**
 * countries-data.js — Standardized Geographic, Sub-Regional, Maritime & Actor Reference Data
 *
 * Provides:
 *   - 175+ ISO 3166-1 sovereign states & territories
 *   - Sub-national conflict theaters & major city coordinates (so pins land on the theater even without Google Geocoding)
 *   - International maritime chokepoints & flashpoints (Gulf of Oman, Strait of Hormuz, Red Sea, etc.)
 *   - Standard demonyms (specificity 0.5, isDemonym: true) so "Nigerian plateau" or "Israeli strike" resolves country & belligerents
 *   - Non-state OSINT actor dictionary (Hamas, Hezbollah, Houthis, RSF, M23, etc.)
 *   - Appearance-ordered extractCountries() and distance-capped findNearest()
 */

const ISO_NUMERIC_NAMES = {
    '4':'Afghanistan','8':'Albania','12':'Algeria','24':'Angola','32':'Argentina',
    '36':'Australia','40':'Austria','31':'Azerbaijan','51':'Armenia','50':'Bangladesh',
    '112':'Belarus','56':'Belgium','84':'Belize','204':'Benin','64':'Bhutan','68':'Bolivia',
    '70':'Bosnia and Herzegovina','72':'Botswana','76':'Brazil','96':'Brunei','100':'Bulgaria',
    '854':'Burkina Faso','108':'Burundi','116':'Cambodia','120':'Cameroon','124':'Canada',
    '140':'Central African Republic','148':'Chad','152':'Chile','156':'China','170':'Colombia',
    '178':'Republic of Congo','180':'DR Congo','188':'Costa Rica','384':'Ivory Coast','191':'Croatia',
    '192':'Cuba','196':'Cyprus','203':'Czech Republic','208':'Denmark','262':'Djibouti',
    '214':'Dominican Republic','218':'Ecuador','818':'Egypt','222':'El Salvador','226':'Equatorial Guinea',
    '232':'Eritrea','233':'Estonia','748':'Eswatini','231':'Ethiopia','242':'Fiji','246':'Finland',
    '250':'France','266':'Gabon','270':'Gambia','268':'Georgia','276':'Germany','288':'Ghana',
    '300':'Greece','320':'Guatemala','324':'Guinea','624':'Guinea-Bissau','328':'Guyana','332':'Haiti',
    '340':'Honduras','348':'Hungary','352':'Iceland','356':'India','360':'Indonesia','364':'Iran',
    '368':'Iraq','372':'Ireland','376':'Israel','380':'Italy','388':'Jamaica','392':'Japan',
    '400':'Jordan','398':'Kazakhstan','404':'Kenya','408':'North Korea','410':'South Korea',
    '414':'Kuwait','417':'Kyrgyzstan','418':'Laos','428':'Latvia','422':'Lebanon','426':'Lesotho',
    '430':'Liberia','434':'Libya','440':'Lithuania','442':'Luxembourg','807':'North Macedonia',
    '450':'Madagascar','454':'Malawi','458':'Malaysia','462':'Maldives','466':'Mali','470':'Malta',
    '478':'Mauritania','484':'Mexico','496':'Mongolia','498':'Moldova','499':'Montenegro',
    '504':'Morocco','508':'Mozambique','104':'Myanmar','516':'Namibia','524':'Nepal',
    '528':'Netherlands','540':'New Caledonia','554':'New Zealand','558':'Nicaragua','562':'Niger',
    '566':'Nigeria','578':'Norway','512':'Oman','586':'Pakistan','275':'Palestine','591':'Panama',
    '598':'Papua New Guinea','600':'Paraguay','604':'Peru','608':'Philippines','616':'Poland',
    '620':'Portugal','630':'Puerto Rico','634':'Qatar','642':'Romania','643':'Russia','646':'Rwanda',
    '682':'Saudi Arabia','686':'Senegal','688':'Serbia','694':'Sierra Leone','702':'Singapore',
    '703':'Slovakia','705':'Slovenia','90':'Solomon Islands','706':'Somalia','710':'South Africa',
    '728':'South Sudan','724':'Spain','144':'Sri Lanka','729':'Sudan','740':'Suriname',
    '752':'Sweden','756':'Switzerland','760':'Syria','158':'Taiwan','762':'Tajikistan','834':'Tanzania',
    '764':'Thailand','626':'Timor-Leste','768':'Togo','780':'Trinidad and Tobago','788':'Tunisia',
    '792':'Turkey','795':'Turkmenistan','800':'Uganda','804':'Ukraine','784':'United Arab Emirates',
    '826':'United Kingdom','840':'United States','858':'Uruguay','860':'Uzbekistan','548':'Vanuatu',
    '862':'Venezuela','704':'Vietnam','887':'Yemen','894':'Zambia','716':'Zimbabwe',
    '-99':'N. Cyprus','10':'Antarctica'
};

const COUNTRIES = [
    // Africa
    { name: 'Nigeria', code: 'NG', lat: 9.08, lng: 7.49, capital: 'Abuja', cities: ['Lagos', 'Kano', 'Maiduguri', 'Kaduna', 'Barkin Ladi', 'Jos'], regions: ['Plateau State', 'Nigerian plateau', 'Borno', 'Zamfara', 'Katsina'] },
    { name: 'Ethiopia', code: 'ET', lat: 9.03, lng: 38.7, capital: 'Addis Ababa', regions: ['Tigray', 'Amhara', 'Oromia'] },
    { name: 'Eritrea', code: 'ER', lat: 15.33, lng: 38.93, capital: 'Asmara' },
    { name: 'Somalia', code: 'SO', lat: 2.05, lng: 45.32, capital: 'Mogadishu', cities: ['Baidoa', 'Hargeisa', 'Garowe', 'Kismayo', 'Bosaso', 'Las Anod', 'Beledweyne', 'Berbera'], regions: ['Somaliland', 'Puntland', 'South West State', 'Jubaland', 'Galmudug', 'Hirshabelle'] },
    { name: 'Kenya', code: 'KE', lat: -1.29, lng: 36.82, capital: 'Nairobi', cities: ['Mombasa', 'Mandera', 'Wajir', 'Garissa', 'Kisumu', 'Eldoret'] },
    { name: 'Sudan', code: 'SD', lat: 15.5, lng: 32.56, capital: 'Khartoum', cities: ['Port Sudan', 'El Fasher', 'Omdurman', 'Nyala', 'El Geneina'], regions: ['Darfur', 'Gezira', 'Kordofan'] },
    { name: 'South Sudan', code: 'SS', lat: 4.85, lng: 31.6, capital: 'Juba' },
    { name: 'DR Congo', code: 'CD', lat: -4.32, lng: 15.31, capital: 'Kinshasa', cities: ['Goma', 'Bukavu'], regions: ['North Kivu', 'South Kivu', 'Ituri'], abbrevs: ['DRC'], altNames: ['Democratic Republic of Congo', 'Democratic Republic of the Congo'] },
    { name: 'Republic of Congo', code: 'CG', lat: -4.27, lng: 15.28, capital: 'Brazzaville', altNames: ['Congo-Brazzaville'] },
    { name: 'Central African Republic', code: 'CF', lat: 4.36, lng: 18.56, capital: 'Bangui', abbrevs: ['CAR'] },
    { name: 'Libya', code: 'LY', lat: 32.9, lng: 13.18, capital: 'Tripoli', cities: ['Benghazi', 'Sirte'] },
    { name: 'Mali', code: 'ML', lat: 12.64, lng: -8.0, capital: 'Bamako', cities: ['Timbuktu', 'Gao', 'Kidal'] },
    { name: 'Niger', code: 'NE', lat: 13.51, lng: 2.11, capital: 'Niamey', cities: ['Agadez'] },
    { name: 'Burkina Faso', code: 'BF', lat: 12.37, lng: -1.52, capital: 'Ouagadougou' },
    { name: 'Chad', code: 'TD', lat: 12.13, lng: 15.06, capital: "N'Djamena" },
    { name: 'Cameroon', code: 'CM', lat: 3.85, lng: 11.5, capital: 'Yaoundé' },
    { name: 'Mozambique', code: 'MZ', lat: -25.97, lng: 32.58, capital: 'Maputo', regions: ['Cabo Delgado'] },
    { name: 'Egypt', code: 'EG', lat: 30.04, lng: 31.24, capital: 'Cairo', cities: ['Alexandria'], regions: ['Sinai'] },
    { name: 'Tunisia', code: 'TN', lat: 36.8, lng: 10.18, capital: 'Tunis' },
    { name: 'Algeria', code: 'DZ', lat: 36.75, lng: 3.06, capital: 'Algiers' },
    { name: 'Morocco', code: 'MA', lat: 33.97, lng: -6.85, capital: 'Rabat', cities: ['Casablanca'], regions: ['Western Sahara'] },
    { name: 'South Africa', code: 'ZA', lat: -25.75, lng: 28.19, capital: 'Pretoria', cities: ['Johannesburg', 'Cape Town'] },
    { name: 'Zimbabwe', code: 'ZW', lat: -17.83, lng: 31.05, capital: 'Harare' },
    { name: 'Rwanda', code: 'RW', lat: -1.94, lng: 29.87, capital: 'Kigali' },
    { name: 'Burundi', code: 'BI', lat: -3.38, lng: 29.36, capital: 'Bujumbura' },
    { name: 'Uganda', code: 'UG', lat: 0.35, lng: 32.58, capital: 'Kampala' },
    { name: 'Tanzania', code: 'TZ', lat: -6.16, lng: 35.75, capital: 'Dodoma', cities: ['Dar es Salaam'] },
    { name: 'Ghana', code: 'GH', lat: 5.56, lng: -0.19, capital: 'Accra' },
    { name: 'Senegal', code: 'SN', lat: 14.69, lng: -17.44, capital: 'Dakar' },
    { name: 'Ivory Coast', code: 'CI', lat: 5.36, lng: -4.01, capital: 'Abidjan', altNames: ["Côte d'Ivoire", "Cote d'Ivoire"] },
    { name: 'Angola', code: 'AO', lat: -8.84, lng: 13.23, capital: 'Luanda' },
    { name: 'Guinea', code: 'GN', lat: 9.64, lng: -13.58, capital: 'Conakry' },
    { name: 'Guinea-Bissau', code: 'GW', lat: 11.86, lng: -15.6, capital: 'Bissau' },
    { name: 'Sierra Leone', code: 'SL', lat: 8.48, lng: -13.23, capital: 'Freetown' },
    { name: 'Liberia', code: 'LR', lat: 6.3, lng: -10.8, capital: 'Monrovia' },
    { name: 'Gambia', code: 'GM', lat: 13.45, lng: -16.58, capital: 'Banjul' },
    { name: 'Mauritania', code: 'MR', lat: 18.07, lng: -15.96, capital: 'Nouakchott' },
    { name: 'Benin', code: 'BJ', lat: 6.37, lng: 2.39, capital: 'Porto-Novo', cities: ['Cotonou'] },
    { name: 'Togo', code: 'TG', lat: 6.13, lng: 1.22, capital: 'Lomé' },
    { name: 'Gabon', code: 'GA', lat: 0.42, lng: 9.47, capital: 'Libreville' },
    { name: 'Equatorial Guinea', code: 'GQ', lat: 3.75, lng: 8.78, capital: 'Malabo' },
    { name: 'Djibouti', code: 'DJ', lat: 11.57, lng: 43.15, capital: 'Djibouti' },
    { name: 'Zambia', code: 'ZM', lat: -15.39, lng: 28.32, capital: 'Lusaka' },
    { name: 'Malawi', code: 'MW', lat: -13.96, lng: 33.77, capital: 'Lilongwe' },
    { name: 'Madagascar', code: 'MG', lat: -18.88, lng: 47.51, capital: 'Antananarivo' },
    { name: 'Namibia', code: 'NA', lat: -22.56, lng: 17.08, capital: 'Windhoek' },
    { name: 'Botswana', code: 'BW', lat: -24.63, lng: 25.9, capital: 'Gaborone' },
    { name: 'Lesotho', code: 'LS', lat: -29.31, lng: 27.48, capital: 'Maseru' },
    { name: 'Eswatini', code: 'SZ', lat: -26.31, lng: 31.14, capital: 'Mbabane', altNames: ['Swaziland'] },

    // Middle East
    { name: 'Israel', code: 'IL', lat: 31.77, lng: 35.22, capital: 'Jerusalem', cities: ['Tel Aviv', 'Haifa', 'Ashkelon', 'Beersheba'], regions: ['Golan Heights'] },
    { name: 'Palestine', code: 'PS', lat: 31.5, lng: 34.47, capital: 'Ramallah', cities: ['Gaza City', 'Khan Younis', 'Rafah', 'Jabalia', 'Deir al-Balah', 'Jenin', 'Nablus', 'Tulkarm', 'Hebron'], regions: ['Gaza', 'Gaza Strip', 'West Bank'] },
    { name: 'Lebanon', code: 'LB', lat: 33.89, lng: 35.5, capital: 'Beirut', cities: ['Nabatieh', 'Tyre', 'Sidon', 'Baalbek'], regions: ['Bekaa', 'Dahieh'] },
    { name: 'Syria', code: 'SY', lat: 33.51, lng: 36.29, capital: 'Damascus', cities: ['Aleppo', 'Idlib', 'Homs', 'Hama', 'Latakia', 'Tartus', 'Deir ez-Zor', 'Raqqa', 'Daraa'] },
    { name: 'Iraq', code: 'IQ', lat: 33.31, lng: 44.37, capital: 'Baghdad', cities: ['Mosul', 'Basra', 'Erbil', 'Kirkuk'] },
    { name: 'Iran', code: 'IR', lat: 35.69, lng: 51.39, capital: 'Tehran', cities: ['Isfahan', 'Natanz', 'Bandar Abbas', 'Shiraz', 'Tabriz', 'Mashhad'] },
    { name: 'Yemen', code: 'YE', lat: 15.35, lng: 44.21, capital: "Sana'a", cities: ['Sanaa', 'Aden', 'Hodeidah', 'Hudaydah', 'Taiz', 'Marib'] },
    { name: 'Saudi Arabia', code: 'SA', lat: 24.71, lng: 46.68, capital: 'Riyadh', cities: ['Jeddah', 'Mecca', 'Dammam'] },
    { name: 'Turkey', code: 'TR', lat: 39.93, lng: 32.86, capital: 'Ankara', cities: ['Istanbul', 'Izmir', 'Diyarbakir'], altNames: ['Turkiye', 'Türkiye'] },
    { name: 'Qatar', code: 'QA', lat: 25.29, lng: 51.53, capital: 'Doha' },
    { name: 'United Arab Emirates', code: 'AE', lat: 24.45, lng: 54.65, capital: 'Abu Dhabi', cities: ['Dubai'], abbrevs: ['UAE'] },
    { name: 'Jordan', code: 'JO', lat: 31.95, lng: 35.95, capital: 'Amman' },
    { name: 'Oman', code: 'OM', lat: 23.61, lng: 58.54, capital: 'Muscat' },
    { name: 'Bahrain', code: 'BH', lat: 26.07, lng: 50.56, capital: 'Manama' },
    { name: 'Kuwait', code: 'KW', lat: 29.38, lng: 47.99, capital: 'Kuwait City' },
    { name: 'Cyprus', code: 'CY', lat: 35.19, lng: 33.38, capital: 'Nicosia' },

    // Europe & Caucasus
    { name: 'Ukraine', code: 'UA', lat: 50.45, lng: 30.52, capital: 'Kyiv', cities: ['Kiev', 'Kharkiv', 'Odesa', 'Odessa', 'Donetsk', 'Luhansk', 'Zaporizhzhia', 'Kherson', 'Dnipro', 'Sumy', 'Mykolaiv', 'Mariupol', 'Lviv', 'Sevastopol', 'Pokrovsk', 'Bakhmut'], regions: ['Donbas', 'Crimea'] },
    { name: 'Russia', code: 'RU', lat: 55.76, lng: 37.62, capital: 'Moscow', cities: ['St Petersburg', 'Belgorod', 'Kursk', 'Rostov', 'Bryansk', 'Voronezh'], regions: ['Dagestan', 'Chechnya'] },
    { name: 'Belarus', code: 'BY', lat: 53.9, lng: 27.57, capital: 'Minsk' },
    { name: 'Armenia', code: 'AM', lat: 40.18, lng: 44.51, capital: 'Yerevan' },
    { name: 'Azerbaijan', code: 'AZ', lat: 40.41, lng: 49.87, capital: 'Baku', regions: ['Nagorno-Karabakh', 'Karabakh'] },
    { name: 'Georgia', code: 'GE', lat: 41.69, lng: 44.8, capital: 'Tbilisi', cities: ['Batumi'], regions: ['Abkhazia', 'South Ossetia'] },
    { name: 'Poland', code: 'PL', lat: 52.23, lng: 21.01, capital: 'Warsaw' },
    { name: 'Germany', code: 'DE', lat: 52.52, lng: 13.41, capital: 'Berlin', cities: ['Munich', 'Frankfurt', 'Hamburg'] },
    { name: 'France', code: 'FR', lat: 48.86, lng: 2.35, capital: 'Paris', cities: ['Marseille', 'Lyon'] },
    { name: 'United Kingdom', code: 'GB', lat: 51.51, lng: -0.13, capital: 'London', cities: ['Manchester', 'Birmingham', 'Glasgow', 'Belfast'], abbrevs: ['UK'], altNames: ['Britain', 'Great Britain'] },
    { name: 'Serbia', code: 'RS', lat: 44.79, lng: 20.47, capital: 'Belgrade' },
    { name: 'Kosovo', code: 'XK', lat: 42.66, lng: 21.17, capital: 'Pristina' },
    { name: 'Albania', code: 'AL', lat: 41.33, lng: 19.82, capital: 'Tirana' },
    { name: 'North Macedonia', code: 'MK', lat: 42.0, lng: 21.43, capital: 'Skopje' },
    { name: 'Moldova', code: 'MD', lat: 47.01, lng: 28.86, capital: 'Chisinau', regions: ['Transnistria'] },
    { name: 'Romania', code: 'RO', lat: 44.43, lng: 26.1, capital: 'Bucharest' },
    { name: 'Greece', code: 'GR', lat: 37.97, lng: 23.73, capital: 'Athens' },
    { name: 'Sweden', code: 'SE', lat: 59.33, lng: 18.07, capital: 'Stockholm' },
    { name: 'Finland', code: 'FI', lat: 60.17, lng: 24.94, capital: 'Helsinki' },
    { name: 'Norway', code: 'NO', lat: 59.91, lng: 10.75, capital: 'Oslo' },
    { name: 'Iceland', code: 'IS', lat: 64.15, lng: -21.94, capital: 'Reykjavik' },
    { name: 'Italy', code: 'IT', lat: 41.9, lng: 12.5, capital: 'Rome', cities: ['Milan', 'Naples'] },
    { name: 'Spain', code: 'ES', lat: 40.42, lng: -3.7, capital: 'Madrid', cities: ['Barcelona'] },
    { name: 'Belgium', code: 'BE', lat: 50.85, lng: 4.35, capital: 'Brussels' },
    { name: 'Netherlands', code: 'NL', lat: 52.37, lng: 4.9, capital: 'Amsterdam', cities: ['The Hague'] },
    { name: 'Luxembourg', code: 'LU', lat: 49.61, lng: 6.13, capital: 'Luxembourg' },
    { name: 'Ireland', code: 'IE', lat: 53.35, lng: -6.26, capital: 'Dublin' },
    { name: 'Portugal', code: 'PT', lat: 38.72, lng: -9.14, capital: 'Lisbon' },
    { name: 'Austria', code: 'AT', lat: 48.21, lng: 16.37, capital: 'Vienna' },
    { name: 'Switzerland', code: 'CH', lat: 46.95, lng: 7.45, capital: 'Bern', cities: ['Geneva', 'Zurich'] },
    { name: 'Czech Republic', code: 'CZ', lat: 50.08, lng: 14.44, capital: 'Prague', altNames: ['Czechia'] },
    { name: 'Hungary', code: 'HU', lat: 47.5, lng: 19.04, capital: 'Budapest' },
    { name: 'Bulgaria', code: 'BG', lat: 42.7, lng: 23.32, capital: 'Sofia' },
    { name: 'Slovakia', code: 'SK', lat: 48.15, lng: 17.11, capital: 'Bratislava' },
    { name: 'Slovenia', code: 'SI', lat: 46.06, lng: 14.51, capital: 'Ljubljana' },
    { name: 'Croatia', code: 'HR', lat: 45.81, lng: 15.98, capital: 'Zagreb' },
    { name: 'Bosnia and Herzegovina', code: 'BA', lat: 43.86, lng: 18.41, capital: 'Sarajevo', altNames: ['Bosnia'] },
    { name: 'Denmark', code: 'DK', lat: 55.68, lng: 12.57, capital: 'Copenhagen' },
    { name: 'Lithuania', code: 'LT', lat: 54.69, lng: 25.28, capital: 'Vilnius' },
    { name: 'Latvia', code: 'LV', lat: 56.95, lng: 24.11, capital: 'Riga' },
    { name: 'Estonia', code: 'EE', lat: 59.44, lng: 24.75, capital: 'Tallinn' },
    { name: 'Montenegro', code: 'ME', lat: 42.44, lng: 19.26, capital: 'Podgorica' },
    { name: 'Malta', code: 'MT', lat: 35.9, lng: 14.51, capital: 'Valletta' },

    // Asia
    { name: 'China', code: 'CN', lat: 39.9, lng: 116.4, capital: 'Beijing', cities: ['Shanghai', 'Hong Kong', 'Shenzhen'], regions: ['Xinjiang', 'Tibet'] },
    { name: 'Taiwan', code: 'TW', lat: 25.03, lng: 121.56, capital: 'Taipei' },
    { name: 'Japan', code: 'JP', lat: 35.68, lng: 139.69, capital: 'Tokyo', cities: ['Osaka', 'Okinawa'] },
    { name: 'South Korea', code: 'KR', lat: 37.57, lng: 126.98, capital: 'Seoul' },
    { name: 'North Korea', code: 'KP', lat: 39.02, lng: 125.75, capital: 'Pyongyang', abbrevs: ['DPRK'] },
    { name: 'India', code: 'IN', lat: 28.61, lng: 77.21, capital: 'New Delhi', cities: ['Mumbai', 'Kolkata', 'Chennai', 'Bengaluru', 'Srinagar'], regions: ['Kashmir', 'Manipur'] },
    { name: 'Pakistan', code: 'PK', lat: 33.69, lng: 73.04, capital: 'Islamabad', cities: ['Karachi', 'Lahore', 'Quetta', 'Peshawar', 'Rawalpindi'], regions: ['Balochistan', 'Reko Diq', 'Khyber Pakhtunkhwa', 'Waziristan'] },
    { name: 'Afghanistan', code: 'AF', lat: 34.53, lng: 69.17, capital: 'Kabul', cities: ['Kandahar', 'Herat', 'Jalalabad'] },
    { name: 'Myanmar', code: 'MM', lat: 19.76, lng: 96.07, capital: 'Naypyidaw', cities: ['Yangon', 'Mandalay'], regions: ['Rakhine', 'Shan', 'Kachin', 'Sagaing'], altNames: ['Burma'] },
    { name: 'Bangladesh', code: 'BD', lat: 23.81, lng: 90.41, capital: 'Dhaka', regions: ["Cox's Bazar"] },
    { name: 'Thailand', code: 'TH', lat: 13.76, lng: 100.5, capital: 'Bangkok' },
    { name: 'Vietnam', code: 'VN', lat: 21.03, lng: 105.85, capital: 'Hanoi', cities: ['Ho Chi Minh City'] },
    { name: 'Philippines', code: 'PH', lat: 14.6, lng: 120.98, capital: 'Manila', regions: ['Mindanao'] },
    { name: 'Indonesia', code: 'ID', lat: -6.21, lng: 106.85, capital: 'Jakarta', regions: ['Papua', 'Sumatra', 'Java'] },
    { name: 'Malaysia', code: 'MY', lat: 3.14, lng: 101.69, capital: 'Kuala Lumpur' },
    { name: 'Singapore', code: 'SG', lat: 1.35, lng: 103.82, capital: 'Singapore' },
    { name: 'Sri Lanka', code: 'LK', lat: 6.93, lng: 79.84, capital: 'Colombo' },
    { name: 'Nepal', code: 'NP', lat: 27.72, lng: 85.32, capital: 'Kathmandu' },
    { name: 'Bhutan', code: 'BT', lat: 27.47, lng: 89.64, capital: 'Thimphu' },
    { name: 'Brunei', code: 'BN', lat: 4.89, lng: 114.94, capital: 'Bandar Seri Begawan' },
    { name: 'Timor-Leste', code: 'TL', lat: -8.56, lng: 125.57, capital: 'Dili', altNames: ['East Timor'] },
    { name: 'Maldives', code: 'MV', lat: 4.18, lng: 73.51, capital: 'Malé' },
    { name: 'Cambodia', code: 'KH', lat: 11.56, lng: 104.92, capital: 'Phnom Penh' },
    { name: 'Laos', code: 'LA', lat: 17.97, lng: 102.63, capital: 'Vientiane' },
    { name: 'Mongolia', code: 'MN', lat: 47.92, lng: 106.91, capital: 'Ulaanbaatar' },

    // Central Asia
    { name: 'Kazakhstan', code: 'KZ', lat: 51.13, lng: 71.43, capital: 'Astana', cities: ['Almaty'] },
    { name: 'Uzbekistan', code: 'UZ', lat: 41.3, lng: 69.28, capital: 'Tashkent' },
    { name: 'Turkmenistan', code: 'TM', lat: 37.96, lng: 58.38, capital: 'Ashgabat' },
    { name: 'Tajikistan', code: 'TJ', lat: 38.56, lng: 68.77, capital: 'Dushanbe' },
    { name: 'Kyrgyzstan', code: 'KG', lat: 42.87, lng: 74.59, capital: 'Bishkek' },

    // Americas
    { name: 'United States', code: 'US', lat: 38.91, lng: -77.04, capital: 'Washington', cities: ['New York', 'Los Angeles', 'Chicago'], abbrevs: ['US', 'U.S.', 'USA'], altNames: ['America'] },
    { name: 'Canada', code: 'CA', lat: 45.42, lng: -75.7, capital: 'Ottawa', cities: ['Toronto', 'Vancouver'] },
    { name: 'Mexico', code: 'MX', lat: 19.43, lng: -99.13, capital: 'Mexico City', regions: ['Sinaloa', 'Chiapas'] },
    { name: 'Brazil', code: 'BR', lat: -15.79, lng: -47.88, capital: 'Brasília', cities: ['São Paulo', 'Rio de Janeiro'] },
    { name: 'Venezuela', code: 'VE', lat: 10.49, lng: -66.88, capital: 'Caracas' },
    { name: 'Colombia', code: 'CO', lat: 4.71, lng: -74.07, capital: 'Bogotá', cities: ['Medellín', 'Cali'] },
    { name: 'Argentina', code: 'AR', lat: -34.61, lng: -58.38, capital: 'Buenos Aires' },
    { name: 'Cuba', code: 'CU', lat: 23.11, lng: -82.37, capital: 'Havana' },
    { name: 'Haiti', code: 'HT', lat: 18.54, lng: -72.34, capital: 'Port-au-Prince' },
    { name: 'Peru', code: 'PE', lat: -12.05, lng: -77.04, capital: 'Lima' },
    { name: 'Chile', code: 'CL', lat: -33.45, lng: -70.67, capital: 'Santiago' },
    { name: 'Ecuador', code: 'EC', lat: -0.18, lng: -78.47, capital: 'Quito', cities: ['Guayaquil'] },
    { name: 'Nicaragua', code: 'NI', lat: 12.15, lng: -86.27, capital: 'Managua' },
    { name: 'El Salvador', code: 'SV', lat: 13.69, lng: -89.19, capital: 'San Salvador' },
    { name: 'Guatemala', code: 'GT', lat: 14.63, lng: -90.51, capital: 'Guatemala City' },
    { name: 'Honduras', code: 'HN', lat: 14.07, lng: -87.19, capital: 'Tegucigalpa' },
    { name: 'Belize', code: 'BZ', lat: 17.25, lng: -88.77, capital: 'Belmopan' },
    { name: 'Bolivia', code: 'BO', lat: -16.5, lng: -68.15, capital: 'La Paz' },
    { name: 'Paraguay', code: 'PY', lat: -25.26, lng: -57.58, capital: 'Asunción' },
    { name: 'Uruguay', code: 'UY', lat: -34.88, lng: -56.17, capital: 'Montevideo' },
    { name: 'Panama', code: 'PA', lat: 8.98, lng: -79.52, capital: 'Panama City' },
    { name: 'Costa Rica', code: 'CR', lat: 9.93, lng: -84.09, capital: 'San José' },
    { name: 'Dominican Republic', code: 'DO', lat: 18.47, lng: -69.9, capital: 'Santo Domingo' },
    { name: 'Jamaica', code: 'JM', lat: 18.0, lng: -76.79, capital: 'Kingston' },
    { name: 'Trinidad and Tobago', code: 'TT', lat: 10.66, lng: -61.51, capital: 'Port of Spain' },
    { name: 'Suriname', code: 'SR', lat: 5.85, lng: -55.17, capital: 'Paramaribo' },
    { name: 'Guyana', code: 'GY', lat: 6.81, lng: -58.16, capital: 'Georgetown' },

    // Oceania
    { name: 'Australia', code: 'AU', lat: -35.28, lng: 149.13, capital: 'Canberra', cities: ['Sydney', 'Melbourne', 'Brisbane'] },
    { name: 'New Zealand', code: 'NZ', lat: -41.29, lng: 174.78, capital: 'Wellington', cities: ['Auckland'] },
    { name: 'Papua New Guinea', code: 'PG', lat: -9.44, lng: 147.18, capital: 'Port Moresby', abbrevs: ['PNG'] },
    { name: 'Fiji', code: 'FJ', lat: -18.14, lng: 178.44, capital: 'Suva' },
    { name: 'Vanuatu', code: 'VU', lat: -17.73, lng: 168.32, capital: 'Port Vila' },
    { name: 'Solomon Islands', code: 'SB', lat: -9.43, lng: 159.95, capital: 'Honiara' },
];

// International maritime flashpoints & chokepoints (treated as high-specificity theaters)
const MARITIME_THEATERS = [
    { name: 'Gulf of Oman', code: 'XO', lat: 24.5, lng: 58.5, isMaritime: true },
    { name: 'Strait of Hormuz', code: 'XH', lat: 26.56, lng: 56.25, altNames: ['Hormuz'], isMaritime: true },
    { name: 'Red Sea', code: 'XR', lat: 20.0, lng: 38.5, isMaritime: true },
    { name: 'Bab el-Mandeb', code: 'XB', lat: 12.58, lng: 43.33, isMaritime: true },
    { name: 'Gulf of Aden', code: 'XA', lat: 12.5, lng: 47.5, isMaritime: true },
    { name: 'Black Sea', code: 'XBS', lat: 43.3, lng: 34.0, isMaritime: true },
    { name: 'South China Sea', code: 'XSC', lat: 14.5, lng: 114.5, isMaritime: true },
    { name: 'Taiwan Strait', code: 'XTS', lat: 24.5, lng: 119.5, isMaritime: true },
    { name: 'Caribbean Sea', code: 'XCB', lat: 15.0, lng: -75.0, altNames: ['Caribbean'], isMaritime: true },
    { name: 'Eastern Mediterranean', code: 'XEM', lat: 34.0, lng: 32.0, isMaritime: true },
    { name: 'Indian Ocean', code: 'XIO', lat: -10.0, lng: 75.0, isMaritime: true },
    { name: 'Pacific Ocean', code: 'XPO', lat: 0.0, lng: -150.0, isMaritime: true },
    { name: 'Atlantic Ocean', code: 'XAO', lat: 15.0, lng: -40.0, isMaritime: true },
    { name: 'Southern Ocean', code: 'XSO', lat: -60.0, lng: 0.0, isMaritime: true },
    { name: 'Arctic Ocean', code: 'XAR', lat: 80.0, lng: 0.0, isMaritime: true },
];

// Sub-national & city coordinates so conflict pins land accurately even without Google Geocoding API
const PLACE_COORDS = {
    'plateau state': [9.22, 9.52], 'nigerian plateau': [9.22, 9.52], 'barkin ladi': [9.54, 8.90], 'jos': [9.90, 8.86],
    'borno': [11.83, 13.15], 'maiduguri': [11.83, 13.15], 'kaduna': [10.52, 7.44], 'lagos': [6.52, 3.38], 'kano': [12.00, 8.52],
    'balochistan': [28.49, 65.10], 'reko diq': [29.13, 62.06], 'quetta': [30.18, 66.97], 'khyber pakhtunkhwa': [34.01, 71.52], 'peshawar': [34.01, 71.52],
    'karachi': [24.86, 67.01], 'lahore': [31.52, 74.36], 'kashmir': [34.08, 74.80], 'srinagar': [34.08, 74.80], 'manipur': [24.82, 93.94],
    'gaza': [31.50, 34.47], 'gaza strip': [31.42, 34.38], 'gaza city': [31.52, 34.45], 'khan younis': [31.35, 34.30],
    'rafah': [31.28, 34.25], 'jabalia': [31.53, 34.48], 'deir al-balah': [31.42, 34.35], 'west bank': [32.00, 35.25],
    'jenin': [32.46, 35.30], 'nablus': [32.22, 35.25], 'tulkarm': [32.31, 35.03], 'hebron': [31.53, 35.10],
    'tel aviv': [32.09, 34.78], 'haifa': [32.79, 34.99], 'golan heights': [33.00, 35.75],
    'nabatieh': [33.38, 35.48], 'tyre': [33.27, 35.20], 'sidon': [33.56, 35.37], 'baalbek': [34.01, 36.21], 'bekaa': [33.85, 35.90],
    'aleppo': [36.20, 37.13], 'idlib': [35.93, 36.63], 'homs': [34.73, 36.71], 'latakia': [35.52, 35.79], 'deir ez-zor': [35.34, 40.14],
    'erbil': [36.19, 44.01], 'kirkuk': [35.47, 44.39], 'mosul': [36.34, 43.13], 'basra': [30.51, 47.78],
    'aden': [12.79, 45.02], 'hodeidah': [14.80, 42.95], 'hudaydah': [14.80, 42.95], 'taiz': [13.58, 44.02], 'marib': [15.46, 45.32],
    'isfahan': [32.65, 51.67], 'natanz': [33.51, 51.92], 'bandar abbas': [27.18, 56.27],
    'kharkiv': [49.99, 36.23], 'odesa': [46.48, 30.72], 'odessa': [46.48, 30.72], 'donetsk': [48.02, 37.80],
    'luhansk': [48.57, 39.31], 'donbas': [48.20, 38.00], 'zaporizhzhia': [47.84, 35.14], 'kherson': [46.64, 32.62],
    'dnipro': [48.46, 35.05], 'sumy': [50.91, 34.80], 'lviv': [49.84, 24.03], 'crimea': [45.30, 34.40], 'sevastopol': [44.62, 33.53],
    'pokrovsk': [48.28, 37.18], 'bakhmut': [48.60, 38.00], 'mariupol': [47.10, 37.55],
    'belgorod': [50.60, 36.59], 'kursk': [51.73, 36.19], 'rostov': [47.24, 39.70], 'bryansk': [53.25, 34.37],
    'dagestan': [42.98, 47.50], 'chechnya': [43.32, 45.69], 'nagorno-karabakh': [39.82, 46.77], 'karabakh': [39.82, 46.77],
    'darfur': [13.50, 25.00], 'el fasher': [13.63, 25.35], 'port sudan': [19.62, 37.22], 'omdurman': [15.65, 32.48], 'nyala': [12.05, 24.88],
    'goma': [-1.68, 29.22], 'bukavu': [-2.51, 28.86], 'north kivu': [-0.70, 29.20], 'south kivu': [-3.00, 28.50], 'ituri': [1.85, 29.90],
    'tigray': [13.50, 39.47], 'amhara': [11.60, 37.39], 'somaliland': [9.56, 44.06], 'puntland': [8.40, 48.48], 'cabo delgado': [-12.33, 39.32],
    'baidoa': [3.11, 43.65], 'hargeisa': [9.56, 44.06], 'garowe': [8.40, 48.48], 'kismayo': [-0.36, 42.55],
    'bosaso': [11.28, 49.18], 'las anod': [8.48, 47.36], 'beledweyne': [4.74, 45.20], 'berbera': [10.44, 45.01],
    'south west state': [3.11, 43.65], 'jubaland': [-0.36, 42.55], 'galmudug': [5.54, 46.39], 'hirshabelle': [3.85, 45.57],
    'mombasa': [-4.04, 39.67], 'mandera': [3.94, 41.86], 'wajir': [1.75, 40.06], 'garissa': [-0.45, 39.64],
    'rakhine': [20.15, 92.90], 'shan': [21.00, 98.00], 'mandalay': [21.96, 96.09], 'yangon': [16.84, 96.17], "cox's bazar": [21.43, 92.01],
    'new york': [40.71, -74.01], 'los angeles': [34.05, -118.24], 'shanghai': [31.23, 121.47], 'hong kong': [22.32, 114.17],
    'xinjiang': [41.75, 86.15], 'tibet': [29.65, 91.10], 'sydney': [-33.87, 151.21], 'melbourne': [-37.81, 144.96],
};

// Standard country demonyms (specificity 0.5: lower than noun country/city names so target theaters win location, while demonyms populate parties & fallback)
const DEMONYMS = {
    'chadian': 'Chad', 'chadians': 'Chad',
    'israeli': 'Israel', 'israelis': 'Israel',
    'palestinian': 'Palestine', 'palestinians': 'Palestine',
    'russian': 'Russia', 'russians': 'Russia',
    'ukrainian': 'Ukraine', 'ukrainians': 'Ukraine',
    'iranian': 'Iran', 'iranians': 'Iran',
    'nigerian': 'Nigeria', 'nigerians': 'Nigeria',
    'pakistani': 'Pakistan', 'pakistanis': 'Pakistan',
    'indian': 'India', 'indians': 'India',
    'south sudanese': 'South Sudan', 'sudanese': 'Sudan',
    'yemeni': 'Yemen', 'yemenis': 'Yemen',
    'lebanese': 'Lebanon',
    'syrian': 'Syria', 'syrians': 'Syria',
    'iraqi': 'Iraq', 'iraqis': 'Iraq',
    'saudi': 'Saudi Arabia', 'saudis': 'Saudi Arabia',
    'libyan': 'Libya', 'libyans': 'Libya',
    'turkish': 'Turkey',
    'chinese': 'China',
    'taiwanese': 'Taiwan',
    'north korean': 'North Korea', 'south korean': 'South Korea',
    'american': 'United States', 'americans': 'United States',
    'british': 'United Kingdom',
    'french': 'France',
    'german': 'Germany',
    'congolese': 'DR Congo',
    'ethiopian': 'Ethiopia', 'ethiopians': 'Ethiopia',
    'somali': 'Somalia', 'somalis': 'Somalia',
    'kenyan': 'Kenya', 'kenyans': 'Kenya',
    'venezuelan': 'Venezuela', 'venezuelans': 'Venezuela',
    'colombian': 'Colombia', 'colombians': 'Colombia',
    'mexican': 'Mexico', 'mexicans': 'Mexico',
    'georgian': 'Georgia', 'georgians': 'Georgia',
    'armenian': 'Armenia', 'armenians': 'Armenia',
    'azerbaijani': 'Azerbaijan',
    'belarusian': 'Belarus',
    'afghan': 'Afghanistan', 'afghans': 'Afghanistan',
    'burmese': 'Myanmar',
    'egyptian': 'Egypt', 'egyptians': 'Egypt',
    'qatari': 'Qatar', 'kuwaiti': 'Kuwait', 'emirati': 'United Arab Emirates',
    'jordanian': 'Jordan', 'bahraini': 'Bahrain', 'omani': 'Oman', 'cypriot': 'Cyprus',
    'polish': 'Poland', 'belgian': 'Belgium', 'belgians': 'Belgium',
    'spanish': 'Spain', 'dutch': 'Netherlands', 'italian': 'Italy', 'italians': 'Italy',
    'portuguese': 'Portugal', 'greek': 'Greece', 'swedish': 'Sweden', 'norwegian': 'Norway',
    'finnish': 'Finland', 'danish': 'Denmark', 'swiss': 'Switzerland', 'austrian': 'Austria',
    'czech': 'Czech Republic', 'hungarian': 'Hungary', 'romanian': 'Romania', 'bulgarian': 'Bulgaria',
    'serbian': 'Serbia', 'croatian': 'Croatia', 'slovak': 'Slovakia', 'slovenian': 'Slovenia',
    'lithuanian': 'Lithuania', 'latvian': 'Latvia', 'estonian': 'Estonia', 'irish': 'Ireland',
    'japanese': 'Japan', 'vietnamese': 'Vietnam', 'thai': 'Thailand', 'filipino': 'Philippines',
    'indonesian': 'Indonesia', 'malaysian': 'Malaysia', 'singaporean': 'Singapore',
    'bangladeshi': 'Bangladesh', 'sri lankan': 'Sri Lanka', 'nepalese': 'Nepal', 'cambodian': 'Cambodia',
    'canadian': 'Canada', 'canadians': 'Canada', 'brazilian': 'Brazil', 'brazilians': 'Brazil',
    'argentine': 'Argentina', 'argentinian': 'Argentina', 'chilean': 'Chile', 'peruvian': 'Peru',
    'cuban': 'Cuba', 'cubans': 'Cuba', 'haitian': 'Haiti', 'haitians': 'Haiti',
    'ecuadorian': 'Ecuador', 'bolivian': 'Bolivia', 'paraguayan': 'Paraguay', 'uruguayan': 'Uruguay',
    'panamanian': 'Panama', 'australian': 'Australia', 'australians': 'Australia',
    'moroccan': 'Morocco', 'algerian': 'Algeria', 'tunisian': 'Tunisia',
    'tanzanian': 'Tanzania', 'ugandan': 'Uganda', 'rwandan': 'Rwanda', 'ghanaian': 'Ghana',
    'senegalese': 'Senegal', 'zimbabwean': 'Zimbabwe', 'zambian': 'Zambia', 'angolan': 'Angola',
    'mozambican': 'Mozambique', 'malian': 'Mali', 'nigerien': 'Niger', 'cameroonian': 'Cameroon',
    'eritrean': 'Eritrea', 'south african': 'South Africa',
};

// Non-state & multilateral OSINT actors for dossier `parties`
const NON_STATE_ACTORS = [
    ['Hamas', /\bHamas\b/i],
    ['Hezbollah', /\bHezbollah\b/i],
    ['Houthis', /\bHouthis?\b/i],
    ['RSF', /\b(RSF|Rapid Support Forces)\b/i],
    ['IDF', /\bIDF\b/],
    ['IRGC', /\b(IRGC|Revolutionary Guards?)\b/i],
    ['M23', /\bM23\b/i],
    ['SDF', /\b(SDF|Syrian Democratic Forces)\b/i],
    ['PKK', /\bPKK\b/i],
    ['Al-Shabaab', /\bAl[- ]Shabaab\b/i],
    ['Boko Haram', /\bBoko Haram\b/i],
    ['ISIS', /\b(ISIS|ISIL|Islamic State)\b/i],
    ['BLA', /\b(BLA|Baloch Liberation Army)\b/i],
    ['TTP', /\b(TTP|Tehrik[- ]i[- ]Taliban)\b/i],
    ['Taliban', /\bTaliban\b/i],
    ['NATO', /\bNATO\b/],
    ['UN', /\b(United Nations|UN)\b/],
];

const SPECIFICITY = { DEMONYM: 0.5, COUNTRY: 1, CAPITAL: 2, CITY: 3, REGION: 3, MARITIME: 3 };

const _nameIndex = new Map();
const _countryByName = new Map();
const _coordIndex = [];

function _index(term, country, specificity, originalTerm, extra = {}) {
    const existing = _nameIndex.get(term);
    if (existing && existing.specificity > specificity) return;
    _nameIndex.set(term, { country, specificity, matchedTerm: originalTerm, ...extra });
}

function _buildIndex() {
    for (const country of COUNTRIES) {
        _countryByName.set(country.name, country);
        _index(country.name.toLowerCase(), country, SPECIFICITY.COUNTRY, country.name);
        if (country.abbrevs) {
            for (const abbrev of country.abbrevs) {
                _index(abbrev.toLowerCase(), country, SPECIFICITY.COUNTRY, country.name, { isAbbrev: true, exactAbbrev: abbrev });
            }
        }
        if (country.altNames) {
            for (const alt of country.altNames) {
                _index(alt.toLowerCase(), country, SPECIFICITY.COUNTRY, country.name);
            }
        }
        if (country.capital) {
            _index(country.capital.toLowerCase(), country, SPECIFICITY.CAPITAL, country.capital === 'Kiev' ? 'Kyiv' : country.capital);
        }
        if (country.cities) {
            for (const city of country.cities) {
                const canonicalCity = city === 'Kiev' ? 'Kyiv' : city === 'Odessa' ? 'Odesa' : city === 'Sanaa' ? "Sana'a" : city === 'Hudaydah' ? 'Hodeidah' : city;
                _index(city.toLowerCase(), country, SPECIFICITY.CITY, canonicalCity);
            }
        }
        if (country.regions) {
            for (const region of country.regions) {
                const canonicalRegion = region === 'Nigerian plateau' ? 'Plateau State' : region === 'Gaza Strip' ? 'Gaza' : region;
                _index(region.toLowerCase(), country, SPECIFICITY.REGION, canonicalRegion);
            }
        }
        _index(country.code.toLowerCase(), country, SPECIFICITY.COUNTRY, country.name);
        _coordIndex.push(country);
    }

    for (const sea of MARITIME_THEATERS) {
        _countryByName.set(sea.name, sea);
        _index(sea.name.toLowerCase(), sea, SPECIFICITY.MARITIME, sea.name, { isMaritime: true });
        if (sea.altNames) {
            for (const alt of sea.altNames) {
                _index(alt.toLowerCase(), sea, SPECIFICITY.MARITIME, sea.name, { isMaritime: true });
            }
        }
    }

    for (const [demonym, countryName] of Object.entries(DEMONYMS)) {
        const country = _countryByName.get(countryName);
        if (country) _index(demonym, country, SPECIFICITY.DEMONYM, country.name, { isDemonym: true });
    }
}

_buildIndex();

const sortedTerms = [..._nameIndex.entries()].sort((a, b) => b[0].length - a[0].length);
const US_PRONOUN_FALSE_POSITIVES = /\b(contact|join|follow|tell|let|gave|give|told|help|allows?|aske?d|email|write|reach)\s+US\b/;

/**
 * Extract geographic & country references from text, returned in order of FIRST appearance in text.
 */
function extractCountries(text, { mentions = false } = {}) {
    if (!text) return [];
    // Mask regional names before matching nested aliases. Preserve source offsets.
    text = text.replace(/\b(?:Latin|Central|South|North|Northern|Southern)\s+America(?:n|ns)?\b/gi,
        region => ' '.repeat(region.length));
    const found = new Map();
    const matchedSpans = [];

    for (const [term, entry] of sortedTerms) {
        const isShortCode = term.length <= 2;
        if (isShortCode && !['us', 'uk'].includes(term)) continue;
        if (term === 'us' && US_PRONOUN_FALSE_POSITIVES.test(text)) {
            // Skip false positives where uppercase boilerplate says "CONTACT US"
            text = text.replace(US_PRONOUN_FALSE_POSITIVES, m => m.slice(0, -2) + 'xx');
        }
        const caseSensitive = isShortCode || Boolean(entry.isAbbrev);
        const rawMatchTerm = entry.isAbbrev ? (entry.exactAbbrev || term.toUpperCase()) : (isShortCode ? term.toUpperCase() : term);
        const escaped = rawMatchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const endsWithDot = rawMatchTerm.endsWith('.');
        const pattern = endsWithDot
            ? `\\b${escaped}(?=$|[^A-Za-z0-9])`
            : `\\b${escaped}\\b`;
        const regex = new RegExp(pattern, caseSensitive ? 'g' : 'gi');

        for (const match of text.matchAll(regex)) {
            const start = match.index, end = start + match[0].length;
            if (matchedSpans.some(span => start < span[1] && end > span[0])) continue;
            matchedSpans.push([start, end]);

            const placeCoords = PLACE_COORDS[term] || PLACE_COORDS[entry.matchedTerm.toLowerCase()] || null;
            const lat = placeCoords ? placeCoords[0] : entry.country.lat;
            const lng = placeCoords ? placeCoords[1] : entry.country.lng;
            const key = mentions ? start : entry.country.code;
            const existing = found.get(key);
            if (!existing) {
                found.set(key, {
                    ...entry.country,
                    lat,
                    lng,
                    hasPlaceCoords: !!placeCoords || !!entry.isMaritime,
                    matchedTerm: entry.matchedTerm,
                    specificity: entry.specificity,
                    isDemonym: !!entry.isDemonym,
                    isMaritime: !!entry.isMaritime,
                    ...(mentions ? { endIndex: end } : {}),
                    firstIndex: start,
                });
            } else {
                const betterSpec = entry.specificity > existing.specificity;
                found.set(key, {
                    ...existing,
                    lat: betterSpec ? lat : existing.lat,
                    lng: betterSpec ? lng : existing.lng,
                    hasPlaceCoords: existing.hasPlaceCoords || (betterSpec && !!placeCoords),
                    matchedTerm: betterSpec ? entry.matchedTerm : existing.matchedTerm,
                    specificity: Math.max(existing.specificity, entry.specificity),
                    isDemonym: existing.isDemonym && !!entry.isDemonym,
                    firstIndex: Math.min(existing.firstIndex, start),
                });
            }
        }
    }

    return [...found.values()].sort((a, b) => a.firstIndex - b.firstIndex);
}

function actorMentions(text) {
    const matches = [];
    for (const [name, re] of NON_STATE_ACTORS) {
        const m = re.exec(text);
        if (m) matches.push({ name, start: m.index, end: m.index + m[0].length });
    }
    return matches;
}

function extractActors(text) {
    if (!text) return [];
    const actors = [];
    for (const [label, re] of NON_STATE_ACTORS) {
        if (re.test(text)) actors.push(label);
    }
    return actors;
}

function classifyOceanBasin(lat, lng) {
    if (lat <= -55) return 'Southern Ocean';
    if (lat >= 68) return 'Arctic Ocean';
    if (lng >= 20 && lng <= 120 && lat <= 25) return 'Indian Ocean';
    if (lng > 120 || lng < -100) return 'Pacific Ocean';
    if (lng >= -100 && lng < 20) return 'Atlantic Ocean';
    return 'International Waters';
}

/**
 * Locate the sovereign country or ocean basin for a coordinate using Natural Earth
 * polygon containment (`geo-engine.js`), falling back to bounded haversine only if polygons aren't present.
 */
function findNearest(lat, lng, maxKm = 800) {
    try {
        const { locateCoordinate } = require('./geo-engine');
        const hit = locateCoordinate(lat, lng);
        if (hit) return hit;
    } catch {}

    const R = 6371;
    let minDist = Infinity;
    let nearest = null;
    for (const c of _coordIndex) {
        const dLat = (c.lat - lat) * Math.PI / 180;
        const dLng = (c.lng - lng) * Math.PI / 180;
        const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat * Math.PI / 180) * Math.cos(c.lat * Math.PI / 180) *
            Math.sin(dLng / 2) ** 2;
        const dist = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        if (dist < minDist) {
            minDist = dist;
            nearest = c;
        }
    }
    if (minDist > maxKm) {
        const basin = classifyOceanBasin(lat, lng);
        return { name: basin, code: 'OC', lat, lng, isOcean: true };
    }
    return nearest;
}

const STATE_MILITARY_ACTORS = new Set(['IDF', 'IRGC']);
const NON_BELLIGERENT_ACTORS = new Set(['IDF', 'IRGC', 'UN', 'NATO']);

const CIVILIAN_NATIONALITY_HEAD_RE = /^\s+(?:(?:dual|foreign|elderly|young|unarmed|missing|abducted|kidnapped|detained|stranded|evacuated|injured|wounded|slain|killed)\s+)?(?:nationals?|citizens?|residents?|tourists?|travelers?|travellers?|visitors?|workers?|laborers?|labourers?|migrants?|immigrants?|refugees?|students?|journalists?|reporters?|correspondents?|photographers?|doctors?|nurses?|medics?|aid\s+workers?|volunteers?|sailors?|seafarers?|mariners?|crew(?:\s+members?)?|pilots?|passengers?|civilians?|expats?|expatriates?|businessm[ae]n|businesswom[ae]n|executives?|engineers?|pilgrims?|backpackers?|hikers?|climbers?|athletes?|players?|artists?|teachers?|professors?|men|man|women|woman|boys?|girls?|child(?:ren)?|famil(?:y|ies)|couples?|brothers?|sisters?|parents?|mothers?|fathers?|hostages?|captives?|prisoners?|detainees?)\b/i;
const QUANTIFIER_BEFORE_RE = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozens?\s+of|scores?\s+of|hundreds?\s+of|several|multiple|many|at\s+least\s+\d+|a|an)\s+$/i;
const PASSIVE_VICTIM_AFTER_RE = /^\s+(?:(?:were|was|are|is|have\s+been|has\s+been)\s+)?(?:killed|dead|injured|wounded|hurt|missing|abducted|kidnapped|detained|arrested|evacuated|stranded|rescued|hospitalized|hospitalised)\b/i;

/**
 * Purely grammatical check distinguishing civilian victim/bystander nationality mentions
 * ("Indian national killed in Dubai", "British tourist injured", "Two Indians killed in Dubai")
 * from sovereign state/military/diplomatic participants ("Indian embassy", "US troops").
 */
function isCivilianNationalityMention(text, mention, { venueCode = null } = {}) {
    if (!text || !mention || !mention.isDemonym) return false;
    if (!Number.isFinite(mention.firstIndex) || !Number.isFinite(mention.endIndex)) return false;
    const after = text.slice(mention.endIndex);
    if (CIVILIAN_NATIONALITY_HEAD_RE.test(after)) return true;
    const surface = text.slice(mention.firstIndex, mention.endIndex);
    if (venueCode && venueCode !== mention.code && /s$/i.test(surface)) {
        const before = text.slice(0, mention.firstIndex);
        if (QUANTIFIER_BEFORE_RE.test(before) && PASSIVE_VICTIM_AFTER_RE.test(after)) return true;
    }
    return false;
}

const _lexemesByCode = new Map();

function _buildLexemes() {
    for (const c of COUNTRIES) {
        const list = [c.name, ...(c.abbrevs || []), ...(c.altNames || [])];
        _lexemesByCode.set(c.code, [...new Set(list.filter(Boolean))]);
    }
    for (const [demonym, countryName] of Object.entries(DEMONYMS)) {
        const country = _countryByName.get(countryName);
        if (!country) continue;
        const list = _lexemesByCode.get(country.code) || [];
        if (!list.includes(demonym)) list.push(demonym);
        _lexemesByCode.set(country.code, list);
    }
}

function countryLexemes(code) {
    if (!code) return [];
    if (!_lexemesByCode.size) _buildLexemes();
    return _lexemesByCode.get(String(code).toUpperCase()) || [];
}

function lookupCountry(identifier) {
    if (!identifier) return null;
    const entry = _nameIndex.get(String(identifier).toLowerCase().trim());
    return entry ? entry.country : null;
}

function getAllCountryNames() {
    return new Set(COUNTRIES.map(c => c.name));
}

function getIsoNumericNames() {
    return ISO_NUMERIC_NAMES;
}

module.exports = {
    COUNTRIES,
    MARITIME_THEATERS,
    PLACE_COORDS,
    ISO_NUMERIC_NAMES,
    SPECIFICITY,
    STATE_MILITARY_ACTORS,
    NON_BELLIGERENT_ACTORS,
    isCivilianNationalityMention,
    extractCountries,
    extractActors,
    actorMentions,
    findNearest,
    lookupCountry,
    countryLexemes,
    getAllCountryNames,
    getIsoNumericNames,
};
