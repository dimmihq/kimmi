package geo

// The countries no time zone in the table points at: an IP database names
// every one of them.
func init() {
	for code, name := range map[string]string{
		"AD": "Andorra", "AF": "Afghanistan", "AG": "Antigua and Barbuda", "AI": "Anguilla", "AL": "Albania", "AO": "Angola",
		"AQ": "Antarctica", "AS": "American Samoa", "AW": "Aruba", "AX": "Åland Islands", "AZ": "Azerbaijan",
		"BA": "Bosnia and Herzegovina", "BB": "Barbados", "BF": "Burkina Faso", "BH": "Bahrain", "BI": "Burundi", "BJ": "Benin",
		"BL": "Saint Barthélemy", "BM": "Bermuda", "BN": "Brunei", "BO": "Bolivia", "BQ": "Caribbean Netherlands", "BS": "Bahamas",
		"BT": "Bhutan", "BW": "Botswana", "BY": "Belarus", "BZ": "Belize", "CF": "Central African Republic", "CG": "Congo",
		"CK": "Cook Islands", "CM": "Cameroon", "CV": "Cabo Verde", "CW": "Curaçao", "CY": "Cyprus", "DJ": "Djibouti",
		"DM": "Dominica", "EC": "Ecuador", "ER": "Eritrea", "FK": "Falkland Islands", "FM": "Micronesia", "FO": "Faroe Islands",
		"GA": "Gabon", "GD": "Grenada", "GF": "French Guiana", "GG": "Guernsey", "GI": "Gibraltar", "GL": "Greenland",
		"GM": "Gambia", "GN": "Guinea", "GP": "Guadeloupe", "GQ": "Equatorial Guinea", "GU": "Guam", "GW": "Guinea-Bissau",
		"GY": "Guyana", "HN": "Honduras", "HT": "Haiti", "IM": "Isle of Man", "JE": "Jersey", "JM": "Jamaica",
		"KG": "Kyrgyzstan", "KH": "Cambodia", "KI": "Kiribati", "KM": "Comoros", "KN": "Saint Kitts and Nevis", "KP": "North Korea",
		"KW": "Kuwait", "KY": "Cayman Islands", "LA": "Laos", "LC": "Saint Lucia", "LI": "Liechtenstein", "LR": "Liberia",
		"LS": "Lesotho", "LY": "Libya", "MC": "Monaco", "MD": "Moldova", "ME": "Montenegro", "MF": "Saint Martin",
		"MG": "Madagascar", "MH": "Marshall Islands", "MK": "North Macedonia", "ML": "Mali", "MM": "Myanmar", "MN": "Mongolia",
		"MO": "Macao", "MP": "Northern Mariana Islands", "MQ": "Martinique", "MR": "Mauritania", "MS": "Montserrat", "MT": "Malta",
		"MU": "Mauritius", "MV": "Maldives", "MW": "Malawi", "MZ": "Mozambique", "NA": "Namibia", "NC": "New Caledonia",
		"NE": "Niger", "NI": "Nicaragua", "NR": "Nauru", "NU": "Niue", "OM": "Oman", "PF": "French Polynesia",
		"PG": "Papua New Guinea", "PM": "Saint Pierre and Miquelon", "PS": "Palestine", "PW": "Palau", "PY": "Paraguay",
		"RE": "Réunion", "RW": "Rwanda", "SB": "Solomon Islands", "SC": "Seychelles", "SD": "Sudan", "SH": "Saint Helena",
		"SI": "Slovenia", "SK": "Slovakia", "SL": "Sierra Leone", "SM": "San Marino", "SO": "Somalia", "SR": "Suriname",
		"SS": "South Sudan", "ST": "São Tomé and Príncipe", "SV": "El Salvador", "SX": "Sint Maarten", "SY": "Syria",
		"SZ": "Eswatini", "TC": "Turks and Caicos Islands", "TD": "Chad", "TG": "Togo", "TJ": "Tajikistan", "TL": "Timor-Leste",
		"TM": "Turkmenistan", "TO": "Tonga", "TT": "Trinidad and Tobago", "TV": "Tuvalu", "UZ": "Uzbekistan", "VA": "Vatican City",
		"VC": "Saint Vincent and the Grenadines", "VG": "British Virgin Islands", "VI": "U.S. Virgin Islands", "VU": "Vanuatu",
		"WF": "Wallis and Futuna", "WS": "Samoa", "XK": "Kosovo", "YE": "Yemen", "YT": "Mayotte", "ZM": "Zambia", "ZW": "Zimbabwe",
	} {
		if _, ok := countries[code]; !ok {
			countries[code] = name
		}
	}
}
