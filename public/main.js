var app = angular.module('app', []);

app.directive('loading', ['$http', function ($http) 
{
	var html = '<div class="progress transparent" style="margin-top: 0px;" ng-cloak><div class="indeterminate blue"></div></div>';
	return {
		restrict: 'E',
		replace: true,
		template: html,
		link: function (scope, element, attrs) 
		{      
			scope.isLoading = function () {return $http.pendingRequests.length > 0;};       
			scope.$watch(scope.isLoading, function (value) {value ? element.removeClass('ng-hide') : element.addClass('ng-hide')});
		}
	};
}]);

app.controller('main', ($scope, $http,  $window) =>
{
	$scope.tipos = [
	{
		key: 'cr',
		val: 'Retenciones'
	},{
		key: 'fv',
		val: 'Facturas'
	},{
		key: 'nc',
		val: 'Nota de Crédito'
	},{
		key: 'nd',
		val: 'Nota de Débito'
	},{
		key: 'gr',
		val: 'Guía de Remisión'
	},{
		key: 'lc',
		val: 'Liquidación de Compra'
	}]	
	$scope.datum = {
		start: new Date(),
		end: new Date(), 
		empresa: [], 
		destinatarios: '', 
		current: '', 
		all: true, 
		cedula_ruc: '', 
		val: false, 
		fecha_autorizacion: true,
		tipo: [
		{
			key: 'cr',
			val: 'Retenciones'
		},{
			key: 'fv',
			val: 'Facturas'
		},{
			key: 'nc',
			val: 'Nota de Crédito'
		},{
			key: 'nd',
			val: 'Nota de Débito'
		},{
			key: 'gr',
			val: 'Guía de Remisión'
		},{
			key: 'lc',
			val: 'Liquidación de Compra'
		}],

	}
	// rutas relativas: la misma pantalla sirve en la raiz y bajo host/<route>/
	$http.get('api/params/empresas').success(async res => {
		$scope.empresas = res;

		// ruta de un grupo (host/<grupo>/): el selector ofrece todas las empresas del grupo y cada
		// consulta indica cual con ?empresa=<slug>
		if (res.length > 0 && res.every(e => e.grupo)) {
			$scope.datum.enGrupo = true;
			$scope.datum.empresa = res.length == 1 ? [res[0]] : [];
			$scope.datum.unica = res.length == 1;
			setTimeout(() => {
				$('select').material_select();
			}, 200);
			return;
		}

		// ruta de una empresa: queda elegida y sin selector
		if (res.length == 1 && res[0].rutaPublica) {
			$scope.datum.empresa = [res[0]];
			$scope.datum.unica = true;
			setTimeout(() => {
				$('select').material_select();
			}, 200);
			return;
		}

		var publicip = '';
		$scope.datum.isPublic = false;
		res.forEach(i=>{
			publicip = i.publicip;
		})


		if (window.location.href.indexOf(publicip) >= 0){
			$scope.datum.isPublic = true;
			$scope.datum.all = false;
			setTimeout(()=>{
				document.getElementById('identificacion').focus()
				document.getElementById('identificacion').select()
			},100)
		}
		setTimeout(() => {
	    	$('select').material_select();
	    }, 200);
   
	})
	.error(() => {
		Materialize.toast('Error de conexión', 1000, 'red')
	})

	// bajo la ruta de un grupo cada llamada nombra la empresa; fuera de un grupo no cambia nada
	$scope.q = slug => ($scope.datum.enGrupo && slug) ? '?empresa=' + encodeURIComponent(slug) : '';

	$scope.empresaFilter = '';
	$scope.empresaOpen = false;

	$scope.filteredEmpresas = () => {
		var q = ($scope.empresaFilter || '').toLowerCase().trim();
		return ($scope.empresas || []).filter(i => !q || (i.empresa || '').toLowerCase().indexOf(q) >= 0 || (i.ruc || '').indexOf(q) >= 0);
	}
	$scope.isSelected = e => $scope.datum.empresa.some(i => i.slug == e.slug);
	$scope.toggleEmpresa = e => {
		var idx = $scope.datum.empresa.findIndex(i => i.slug == e.slug);
		if (idx >= 0) $scope.datum.empresa.splice(idx, 1);
		else $scope.datum.empresa.push(e);
	}
	$scope.selectFiltered = () => {
		$scope.filteredEmpresas().forEach(e => { if (!$scope.isSelected(e)) $scope.datum.empresa.push(e); });
	}
	document.addEventListener('click', ev => {
		if (!ev.target.closest('.empresa-picker')) $scope.$apply(() => { $scope.empresaOpen = false; });
	})

	$scope.$watch('datum.all', (n,o) => {
		if (n===o) return;
		if (!n){
			setTimeout(()=>{
				document.getElementById('identificacion').focus()
				document.getElementById('identificacion').select()
			},100)
			
		}

	},true)

	xmlToJson = e => {
        var t = {};
        if (1 == e.nodeType) {
            if (e.attributes.length > 0) {
                t["@attributes"] = {};
                for (var o = 0; o < e.attributes.length; o++) {
                    var i = e.attributes.item(o);
                    t["@attributes"][i.nodeName] = i.nodeValue
                }
            }
        } else 3 == e.nodeType && (t = e.nodeValue);
        if (e.hasChildNodes())
            for (var s = 0; s < e.childNodes.length; s++) {
                var a = e.childNodes.item(s),
                    n = a.nodeName;
                if (void 0 === t[n]) t[n] = xmlToJson(a);
                else {
                    if (void 0 === t[n].push) {
                        var r = t[n];
                        t[n] = [], t[n].push(r)
                    }
                    t[n].push(xmlToJson(a))
                }
            }
        return t
    }

	$scope.convert_date = date => {
		return moment(date, 'YYYY-MM-DDTHH:mm:ss').format('DD/MM/YYYY')
	}



	$scope.get = async() =>{

		if (!$scope.datum.all && $scope.datum.cedula_ruc == ''){
			Materialize.toast('Escriba una cédula válida por favor', 3000, 'orange')
			document.getElementById('identificacion').focus()
			return;
		}
		if ($scope.datum.empresa.length == 0){
			Materialize.toast('Seleccione al menos una empresa', 3000, 'orange')
			$scope.empresaOpen = true;
			return;
		}
		var estacion= ','
		var punto = ','
		var empresas = ','
        $scope.datum.empresa.forEach(i=>{
            empresas+=i.ruc+','
	    	estacion+= i.estacion + (i.estacion == '' ? '' : ',')
	    	punto+= i.punto + (i.punto == '' ? '' : ',')
        })

        var tipos = ','
        $scope.datum.tipo.forEach(i=>{
            tipos+=i.key+','
        })
		
        var databases = [];
        $scope.datum.empresa.forEach(i => {
		
        	var isThere = false;
        	for(var j=0; j< databases.length; j++){
        		// en un grupo las empresas comparten BD pero cada consulta es de una sola empresa
        		if (!$scope.datum.enGrupo && i.db == databases[j].db && i.host == databases[j].host){
        			isThere = true;
        			break;
        		}
        	}
        	if (!isThere) databases.push(i);
        })



	

        $scope.data = [];
        var url = $scope.datum.all ?  'api/documentoLike/'+document.getElementById('start').value+'&'+document.getElementById('end').value+'&'  : 'api/documento/'+$scope.datum.cedula_ruc+'&'+document.getElementById('start').value+'&'+document.getElementById('end').value+'&';
        databases.forEach(async i => {
			$http.post(url+i.db+$scope.q(i.slug), {empresas,estacion,punto, tipos, params:{fecha_autorizacion: $scope.datum.fecha_autorizacion}})
			.success(res => {
				$scope.total = 0;
				if(res.length > 0){
					res.forEach(j => {
						$scope.total+= parseFloat(j.val);
						j.origin = i.db;
						j.slug = i.slug;
						$scope.data.push(j);
					})	

				}


			}) 
			.error(() => {
				Materialize.toast('Error de conexión', 1000, 'red')
			})      	
        })
	}

	$scope.downloadXML = async (idx) => {
		const row = $scope.data[idx];
		if (!row || !row.ce_id) { Materialize.toast('No hay ce_id', 1500, 'red'); return; }
		const db = row.origin;

		const url = `api/getXmlById/${encodeURIComponent(db)}/${encodeURIComponent(row.ce_id)}${$scope.q(row.slug)}`;
		fetch(url).then(async r => {
			if (!r.ok) return Herramientas.Notificar('XML no disponible');
			const txt = await r.text();
			const blob = new Blob([txt], { type: 'application/xml;charset=utf-8' });
			const a = document.createElement('a');
			a.href = URL.createObjectURL(blob);
			a.download = `${row.numero_comprobante}.xml`;
			a.click();
			URL.revokeObjectURL(a.href);
		});
	};

	$scope.downloadPDF = async (idx) => {
		try {
			const row = $scope.data[idx];
			if (!row || !row.ce_id) { Materialize.toast('No hay ce_id', 1500, 'red'); return; }

			const db = row.origin;

			const resXml = await fetch(`api/getXmlById/${encodeURIComponent(db)}/${encodeURIComponent(row.ce_id)}${$scope.q(row.slug)}`);
			if (!resXml.ok) { Materialize.toast('XML no disponible', 1500, 'orange'); return; }
			var xml = await resXml.text();

			let tipo = '';
			switch (row.tipo_comprobante) {
			case 'FV': tipo = 'factura'; break;
			case 'CR': tipo = 'retencion'; break;
			case 'NC': tipo = 'credito'; break;
			case 'ND': tipo = 'debito'; break;
			case 'GR': tipo = 'remision'; break;
			case 'LC': tipo = 'liquidacion'; break;
			default:
				Materialize.toast('Tipo de comprobante no soportado', 1500, 'red');
				return;
			}
			xml = xml.replace(/\0/g, '')
			var parser = new DOMParser();
			var xmlDoc = parser.parseFromString(xml,"text/xml");
			var json = xmlToJson(xmlDoc)
			if (tipo == 'retencion') {
				if (parseFloat(json.comprobanteRetencion['@attributes'].version) >= 2)
					tipo = 'retencion2';
			}
			const fechaAut = row.fecha_autorizacion || '';
			const resRide = await $http.post(`api/documento/ride/${tipo}/${fechaAut}${$scope.q(row.slug)}`, { xml });

			const fileName = (resRide && resRide.data) ? resRide.data : resRide; 
			if (!fileName) { Materialize.toast('No se obtuvo el PDF', 1500, 'orange'); return; }
			window.open(escape(`api/pdf/${fileName}`) + $scope.q(row.slug), '_blank');
		} catch (err) {
			console.error(err);
			Materialize.toast('Error al generar el PDF', 1500, 'red');
		}
	};

	$scope.mail = () => {
		var i = $scope.datum.current;
		var database = $scope.empresas.find(j=>j.ruc == $scope.data[i].ruc_emisor);
		let destinatarios;
		if (database.mailsDefault.manual)
			destinatarios = $scope.datum.destinatarios.concat(','+database.mailsDefault.mail);
		else
			destinatarios = $scope.datum.destinatarios;
		$http.get('api/mail/'+$scope.data[i].origin+'/'+$scope.data[i].ce_id+'/'+destinatarios+$scope.q($scope.data[i].slug))
			.success(res => {
				Materialize.toast('Correo enviado', 1000, 'green')
			})
			.error(err => {
				Materialize.toast('Error de conexión', 1000, 'red')
			})
	}	

	// Envia el comprobante SOLO por WhatsApp (al celular registrado del cliente), sin correo.
	$scope.sendWhatsApp = (idx) => {
		const row = $scope.data[idx];
		if (!row || !row.ce_id) {
			Materialize.toast('Documento sin XML (ce_id vacío)', 2500, 'red');
			return;
		}
		if (row.waSending) return;
		row.waSending = true;
		$http.get('api/whatsapp/' + row.origin + '/' + row.ce_id + $scope.q(row.slug))
			.success(() => {
				row.waSending = false;
				Materialize.toast('WhatsApp enviado', 2000, 'green');
			})
			.error((err, status) => {
				row.waSending = false;
				const msg = (err && err.message) || (status ? 'Error ' + status : 'Error de conexión');
				Materialize.toast('No se envió por WhatsApp: ' + msg, 6000, 'red');
			});
	};

	$scope.openMail = async (idx) => {
		try {
			$scope.datum.destinatarios = '';
			$scope.datum.current = idx;
			const row = $scope.data[idx];
			if (!row || !row.ce_id) {
				Materialize.toast('Documento sin XML (ce_id vacío)', 1500, 'red');
				openModal('mail');
				return;
			}

			let tipo = '';
			switch (row.tipo_comprobante) {
				case 'FV': tipo = 'factura'; break;
				case 'CR': tipo = 'comprobanteRetencion'; break;
				case 'NC': tipo = 'notaCredito'; break;
				case 'ND': tipo = 'notaDebito'; break;
				case 'GR': tipo = 'guiaRemision'; break;
				case 'LC': tipo = 'liquidacionCompra'; break;
				default:
					Materialize.toast('Tipo de comprobante no soportado', 1500, 'red');
					openModal('mail');
					return;
			}

			let xml = row.ce_xml;

			if (!xml || !xml.trim()) {
				const db = row.origin;
				const resXml = await fetch(`api/getXmlById/${encodeURIComponent(db)}/${encodeURIComponent(row.ce_id)}${$scope.q(row.slug)}`);
				if (!resXml.ok) {
					Materialize.toast('XML no disponible para este comprobante', 1500, 'orange');
					openModal('mail');
					return;
				}
				xml = await resXml.text();
			}

			xml = xml.replace(/\0/g, '');
			const parser = new DOMParser();
			const xmlDoc = parser.parseFromString(xml, 'text/xml');
			const json = xmlToJson(xmlDoc);

			const root = json[tipo];
			let emails = '';

			if (root && root.infoAdicional && root.infoAdicional.campoAdicional) {
				let campos = root.infoAdicional.campoAdicional;

				if (!Array.isArray(campos)) {
					campos = [campos];
				}

				campos.forEach(c => {
					const nombre = c['@attributes'] && c['@attributes'].nombre;
					if (nombre && nombre.toLowerCase() === 'email') {
						const texto = (c['#text'] || c._text || '').trim();
						if (texto) {
							emails += (emails ? ',' : '') + texto;
						}
					}
				});
			}

			if (emails) {
				emails = emails.replace(/;/g, ',');
			}

			$scope.$apply(() => {
				$scope.datum.destinatarios = emails;
			});

			openModal('mail');

		} catch (err) {
			console.error(err);
			Materialize.toast('Error leyendo XML para correo', 1500, 'red');
			openModal('mail');
		}
	}
});

app.controller('config', ($scope, $http) =>
{
	$scope.data = []

	// panel de solo lectura, uso local: sin clave
	$http.get('/api/params/config').success(res => {
		$scope.data = res;
	})
	.error(() => {
		Materialize.toast('Error de conexión', 1000, 'red')
	})

	$scope.add = () =>{
		$scope.data.databases.push($scope.data.databases[$scope.data.databases.length-1])
	}
	
});