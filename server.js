const express = require('express');
const mysql = require('mysql2');
const bcrypt = require('bcryptjs');
const cors = require('cors');

const app = express();

app.use(cors());
app.use(express.json());

// Conexión a MariaDB
const db = mysql.createConnection({
    host: 'localhost',
    user: 'root',                  
    password: 'password', // Asegúrate de que sea tu contraseña real de MariaDB
    database: 'proyecto_final_db' // Asegúrate de que se llame así en DBeaver
});

// Conectar a la base de datos
db.connect((err) => {
    if (err) {
        console.error('Error crítico al conectar a MariaDB:', err);
        return;
    }
    console.log('¡Conectado exitosamente a la base de datos MariaDB!');
});

// ====================================================================
// MÓDULO 1: AUTENTICACIÓN Y USUARIOS
// ====================================================================

// 1. RUTA: Registrar Usuarios (POST)
app.post('/api/registro', async (req, res) => {
    const { nombre, email, password } = req.body;

    if (!nombre || !email || !password) {
        return res.status(400).json({ error: 'Todos los campos son obligatorios.' });
    }

    try {
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const sql = `INSERT INTO usuarios (nombre, email, password) VALUES (?, ?, ?)`;
        
        db.query(sql, [nombre, email, hashedPassword], (err, result) => {
            if (err) {
                if (err.code === 'ER_DUP_ENTRY') {
                    return res.status(400).json({ error: 'El correo electrónico ya está registrado.' });
                }
                return res.status(500).json({ error: 'Error al guardar en la base de datos.' });
            }
            res.status(201).json({ message: 'Usuario registrado con éxito' });
        });
    } catch (e) {
        res.status(500).json({ error: 'Error interno del servidor.' });
    }
});

// 2. RUTA: Iniciar Sesión / Login (POST)
app.post('/api/login', (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        return res.status(400).json({ error: 'Todos los campos son obligatorios.' });
    }

    const sql = `SELECT * FROM usuarios WHERE email = ?`;
    db.query(sql, [email], async (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Error en la base de datos.' });
        }
        
        if (results.length === 0) {
            return res.status(400).json({ error: 'El correo electrónico no está registrado.' });
        }

        const usuario = results[0];

        const coincide = await bcrypt.compare(password, usuario.password);
        if (!coincide) {
            return res.status(400).json({ error: 'La contraseña es incorrecta.' });
        }

        res.status(200).json({ 
            message: 'Inicio de sesión exitoso',
            nombreUsuario: usuario.nombre 
        });
    });
});

// ====================================================================
// MÓDULO 2 Y 3: CARTELERA, RESERVAS Y DULCERÍA
// ====================================================================

function parseSeatLabel(seatLabel) {
    if (typeof seatLabel !== 'string') return null;
    const trimmed = seatLabel.trim().toUpperCase();
    const match = trimmed.match(/^([A-Z]+)(\d+)$/);
    if (match) {
        return {
            fila: match[1],
            numero: parseInt(match[2], 10)
        };
    }
    if (/^\d+$/.test(trimmed)) {
        return { id_asiento: parseInt(trimmed, 10) };
    }
    return null;
}

app.post('/api/comprar', async (req, res) => {
    const { email, id_funcion, metodo_pago, total, asientosSeleccionados, promo_codigo } = req.body;
    const funcionId = Number(id_funcion);

    if (!email || !Number.isInteger(funcionId) || funcionId <= 0 || !metodo_pago || !Array.isArray(asientosSeleccionados) || asientosSeleccionados.length === 0) {
        return res.status(400).json({ error: 'Email, función válida, método de pago y asientos son obligatorios.' });
    }

    const dbPromise = db.promise();
    let transactionStarted = false;

    try {
        const [usuarioResults] = await dbPromise.query('SELECT id_usuario FROM usuarios WHERE email = ?', [email]);
        if (usuarioResults.length === 0) {
            return res.status(400).json({ error: 'El correo electrónico no está registrado.' });
        }

        const id_usuario = usuarioResults[0].id_usuario;
        const [funcionResults] = await dbPromise.query('SELECT id_sala, precio FROM funciones WHERE id_funcion = ?', [funcionId]);
        if (funcionResults.length === 0) {
            return res.status(400).json({ error: `La función seleccionada no existe.` });
        }

        const id_sala = funcionResults[0].id_sala;
        const precioFuncion = parseFloat(funcionResults[0].precio) || 0;
        const totalCalculado = precioFuncion * asientosSeleccionados.length;

        await dbPromise.beginTransaction();
        transactionStarted = true;

        const reservaSql = 'INSERT INTO reservas (id_usuario, id_funcion, total_pago, fecha_reserva) VALUES (?, ?, ?, NOW())';
        const [reservaResult] = await dbPromise.query(reservaSql, [id_usuario, funcionId, totalCalculado]);
        const id_reserva = reservaResult.insertId;

        for (const seatItem of asientosSeleccionados) {
            const seat = parseSeatLabel(seatItem);
            if (!seat) {
                throw { status: 400, message: `Formato de asiento inválido: ${seatItem}` };
            }

            const findSeatSql = seat.id_asiento
                ? 'SELECT id_asiento FROM asientos WHERE id_asiento = ? AND id_sala = ?'
                : 'SELECT id_asiento FROM asientos WHERE fila = ? AND numero = ? AND id_sala = ?';
            const findSeatParams = seat.id_asiento ? [seat.id_asiento, id_sala] : [seat.fila, seat.numero, id_sala];
            const [seatResults] = await dbPromise.query(findSeatSql, findSeatParams);

            let id_asiento;
            if (seatResults.length > 0) {
                id_asiento = seatResults[0].id_asiento;
            } else {
                if (seat.id_asiento) {
                    throw { status: 400, message: `El asiento con ID ${seat.id_asiento} no existe en esta sala.` };
                }
                const [insertSeatResult] = await dbPromise.query('INSERT INTO asientos (id_sala, fila, numero) VALUES (?, ?, ?)', [id_sala, seat.fila, seat.numero]);
                id_asiento = insertSeatResult.insertId;
            }

            const reservedSql = `SELECT COUNT(*) AS cantidad FROM detalle_reservas dr
                JOIN reservas r ON dr.id_reserva = r.id_reserva
                WHERE r.id_funcion = ? AND dr.id_asiento = ?`;
            const [reservedResults] = await dbPromise.query(reservedSql, [funcionId, id_asiento]);
            if (reservedResults[0].cantidad > 0) {
                throw { status: 400, message: `El asiento ${seatItem} ya está reservado.` };
            }

            const insertDetalleSql = 'INSERT INTO detalle_reservas (id_reserva, id_asiento) VALUES (?, ?)';
            await dbPromise.query(insertDetalleSql, [id_reserva, id_asiento]);
        }

        await dbPromise.commit();
        transactionStarted = false;

        const [fechaRows] = await dbPromise.query('SELECT fecha_reserva FROM reservas WHERE id_reserva = ?', [id_reserva]);
        res.status(201).json({
            message: 'Compra completada con éxito.',
            id_reserva,
            total: totalCalculado,
            fecha_reserva: fechaRows[0].fecha_reserva,
            asientos: asientosSeleccionados
        });
    } catch (error) {
        if (transactionStarted) await dbPromise.rollback();
        if (error && error.status) return res.status(error.status).json({ error: error.message });
        return res.status(500).json({ error: 'Error al procesar la compra.' });
    }
});

app.get('/api/funcion/:id_funcion', (req, res) => {
    const { id_funcion } = req.params;
    const sql = `SELECT f.id_funcion, f.fecha, f.hora, f.precio, p.titulo AS pelicula_titulo, s.nombre AS sala_nombre, c.nombre AS cine_nombre
                 FROM funciones f JOIN peliculas p ON f.id_pelicula = p.id_pelicula JOIN salas s ON f.id_sala = s.id_sala JOIN cines c ON s.id_cine = c.id_cine
                 WHERE f.id_funcion = ?`;
    db.query(sql, [id_funcion], (err, results) => {
        if (err) return res.status(500).json({ error: 'Error al obtener función.' });
        if (results.length === 0) return res.status(404).json({ error: 'Función no encontrada.' });
        res.status(200).json({
            id_funcion: results[0].id_funcion,
            fecha: results[0].fecha,
            hora: results[0].hora,
            precio: results[0].precio,
            pelicula: results[0].pelicula_titulo,
            sala: results[0].sala_nombre,
            cine: results[0].cine_nombre
        });
    });
});

app.get('/api/asientos-ocupados/:id_funcion', (req, res) => {
    const { id_funcion } = req.params;
    const sql = `SELECT a.fila, a.numero FROM detalle_reservas dr JOIN reservas r ON dr.id_reserva = r.id_reserva JOIN asientos a ON dr.id_asiento = a.id_asiento WHERE r.id_funcion = ?`;
    db.query(sql, [id_funcion], (err, results) => {
        if (err) return res.status(500).json({ error: 'Error al obtener asientos.' });
        res.status(200).json({ ocupados: results.map(r => ({ fila: r.fila, numero: r.numero })) });
    });
});

app.get('/api/mis-reservas', (req, res) => {
    const { email } = req.query;
    if (!email) return res.status(400).json({ error: 'El parámetro email es requerido.' });

    const sql = `SELECT r.id_reserva, r.total_pago, r.fecha_reserva, f.id_funcion, f.fecha AS funcion_fecha, f.hora AS funcion_hora, f.precio AS precio_funcion,
                        p.id_pelicula, p.titulo AS pelicula_titulo, p.genero AS pelicula_genero, s.id_sala, s.nombre AS sala_nombre, c.id_cine, c.nombre AS cine_nombre, c.direccion AS cine_direccion,
                        GROUP_CONCAT(CONCAT(a.fila, a.numero) ORDER BY a.fila, a.numero SEPARATOR ', ') AS asientos
                 FROM reservas r JOIN usuarios u ON r.id_usuario = u.id_usuario JOIN funciones f ON r.id_funcion = f.id_funcion JOIN peliculas p ON f.id_pelicula = p.id_pelicula
                 JOIN salas s ON f.id_sala = s.id_sala JOIN cines c ON s.id_cine = c.id_cine LEFT JOIN detalle_reservas dr ON r.id_reserva = dr.id_reserva LEFT JOIN asientos a ON dr.id_asiento = a.id_asiento
                 WHERE u.email = ? GROUP BY r.id_reserva, f.id_funcion, p.id_pelicula, s.id_sala, c.id_cine ORDER BY r.fecha_reserva DESC`;

    db.query(sql, [email], (err, results) => {
        if (err) return res.status(500).json({ error: 'Error al obtener las reservas.' });
        const reservas = results.map((row) => ({
            id_reserva: row.id_reserva,
            total_pago: row.total_pago,
            fecha_reserva: row.fecha_reserva,
            funcion: { id_funcion: row.id_funcion, fecha: row.funcion_fecha, hora: row.funcion_hora, precio: row.precio_funcion },
            pelicula: { id_pelicula: row.id_pelicula, titulo: row.pelicula_titulo, genero: row.pelicula_genero },
            sala: { id_sala: row.id_sala, nombre: row.sala_nombre },
            cine: { id_cine: row.id_cine, nombre: row.cine_nombre, direccion: row.cine_direccion },
            asientos: row.asientos ? row.asientos.split(', ') : []
        }));
        res.status(200).json({ reservas });
    });
});

app.get('/api/promociones-usuario', (req, res) => {
    const { email } = req.query;
    const sql = `SELECT pr.id_promocion, pr.nombre, pr.descripcion, pr.descuento FROM usuarios_promociones up JOIN usuarios u ON up.id_usuario = u.id_usuario JOIN promociones pr ON up.id_promocion = pr.id_promocion WHERE u.email = ?`;
    db.query(sql, [email], (err, results) => {
        if (err) return res.status(500).json({ error: 'Error al obtener promociones.' });
        res.status(200).json({ promociones: results });
    });
});

app.get('/api/dulceria/productos', (req, res) => {
    const sql = `SELECT id_producto, id_categoria, nombre, precio, descripcion FROM productos_dulceria`;
    db.query(sql, (err, results) => {
        if (err) return res.status(500).json({ error: 'Error al obtener productos.' });
        res.status(200).json(results);
    });
});

app.get('/api/dulceria/combos', (req, res) => {
    const sql = `SELECT id_combo, nombre, precio, descripcion FROM combos`;
    db.query(sql, (err, results) => {
        if (err) return res.status(500).json({ error: 'Error al obtener combos.' });
        res.status(200).json(results);
    });
});

app.post('/api/dulceria/comprar', async (req, res) => {
    const { email, items, total, metodo_pago } = req.body;

    if (!email || !items || !Array.isArray(items) || items.length === 0 || !total || !metodo_pago) {
        return res.status(400).json({ error: 'Faltan datos obligatorios.' });
    }

    const dbPromise = db.promise();
    let transactionStarted = false;

    try {
        const [userResults] = await dbPromise.query('SELECT id_usuario FROM usuarios WHERE email = ?', [email]);
        if (userResults.length === 0) return res.status(400).json({ error: 'Usuario no encontrado.' });
        const id_usuario = userResults[0].id_usuario;

        await dbPromise.beginTransaction();
        transactionStarted = true;

        const sqlVenta = `INSERT INTO ventas_dulceria (id_usuario, total, metodo_pago, fecha_venta) VALUES (?, ?, ?, NOW())`;
        const [ventaResult] = await dbPromise.query(sqlVenta, [id_usuario, total, metodo_pago]);
        const id_venta = ventaResult.insertId;

        const sqlDetalle = `INSERT INTO detalle_venta_dulceria (id_venta, id_producto, id_combo, cantidad, precio_unitario) VALUES (?, ?, ?, ?, ?)`;
        for (const item of items) {
            const id_producto = item.tipo === 'producto' ? item.id : null;
            const id_combo = item.tipo === 'combo' ? item.id : null;
            await dbPromise.query(sqlDetalle, [id_venta, id_producto, id_combo, item.cantidad, item.precio]);
        }

        await dbPromise.commit();
        res.status(201).json({ message: '¡Compra de dulcería registrada con éxito!', id_venta });
    } catch (error) {
        if (transactionStarted) await dbPromise.rollback();
        res.status(500).json({ error: 'Error al procesar el pago de dulcería.' });
    }
});

// ====================================================================
// MÓDULOS 4 Y 5: PERFIL, FIDELIZACIÓN Y PEDIDOS A BUTACA
// ====================================================================

app.get('/api/usuario/fidelizacion', async (req, res) => {
    const { email } = req.query;
    if (!email) return res.status(400).json({ error: 'El email es requerido.' });

    const dbPromise = db.promise();
    try {
        const sql = `
            SELECT u.id_usuario, tm.nombre AS nivel_vip, mu.puntos_acumulados, me.saldo AS saldo_monedero
            FROM usuarios u
            LEFT JOIN membresias_usuario mu ON u.id_usuario = mu.id_usuario
            LEFT JOIN tipos_membresia tm ON mu.id_tipo = tm.id_tipo
            LEFT JOIN monedero_electronico me ON u.id_usuario = me.id_usuario
            WHERE u.email = ?`;
        
        const [results] = await dbPromise.query(sql, [email]);
        if (results.length === 0) return res.status(404).json({ error: 'Usuario no encontrado.' });
        res.status(200).json(results[0]);
    } catch (error) {
        res.status(500).json({ error: 'Error al obtener datos de fidelización.' });
    }
});

app.post('/api/pedidos-butaca', async (req, res) => {
    const { id_reserva, productos } = req.body;

    if (!id_reserva || !productos || productos.length === 0) {
        return res.status(400).json({ error: 'Datos incompletos para el pedido a butaca.' });
    }

    const dbPromise = db.promise();
    let transactionStarted = false;

    try {
        await dbPromise.beginTransaction();
        transactionStarted = true;

        const [empleados] = await dbPromise.query('SELECT id_empleado FROM empleados WHERE rol = "Repartidor" LIMIT 1');
        const id_empleado = empleados.length > 0 ? empleados[0].id_empleado : null;

        const [pedidoResult] = await dbPromise.query(
            `INSERT INTO pedidos_en_butaca (id_reserva, id_empleado, estado, fecha_pedido) VALUES (?, ?, 'En Preparación', NOW())`,
            [id_reserva, id_empleado]
        );
        const id_pedido = pedidoResult.insertId;

        for (const prod of productos) {
            await dbPromise.query(
                `INSERT INTO detalle_pedido_butaca (id_pedido, id_producto, cantidad, precio_unitario) VALUES (?, ?, ?, ?)`,
                [id_pedido, prod.id_producto, prod.cantidad, prod.precio_unitario]
            );
        }

        await dbPromise.commit();
        res.status(201).json({ message: '🛎️ ¡Tu pedido va en camino a tu butaca!', id_pedido });
    } catch (error) {
        if (transactionStarted) await dbPromise.rollback();
        res.status(500).json({ error: 'Error al procesar el pedido a butaca.' });
    }
});

// ====================================================================
// MÓDULO 6: SERVICIOS (RENTA DE SALAS) - CORREGIDO
// ====================================================================

app.post('/api/servicios/renta-sala', async (req, res) => {
    const { email, id_sala, tipo_evento, fecha_evento, duracion_horas, observaciones } = req.body;

    if (!email || !id_sala || !tipo_evento || !fecha_evento || !duracion_horas) {
        return res.status(400).json({ error: 'Todos los campos excepto observaciones son obligatorios.' });
    }

    const dbPromise = db.promise();
    try {
        const [user] = await dbPromise.query('SELECT id_usuario FROM usuarios WHERE email = ?', [email]);
        if (user.length === 0) return res.status(404).json({ error: 'Usuario no registrado.' });

        const sql = `INSERT INTO solicitudes_renta_salas (id_usuario, id_sala, tipo_evento, fecha_evento, duracion_horas, estado, observaciones) 
                     VALUES (?, ?, ?, ?, ?, 'Pendiente', ?)`;
        
        await dbPromise.query(sql, [user[0].id_usuario, id_sala, tipo_evento, fecha_evento, duracion_horas, observaciones || '']);
        res.status(201).json({ message: '📅 Solicitud de renta enviada con éxito. Revisaremos la disponibilidad.' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Error al procesar la solicitud de renta.' });
    }
});

// ====================================================================
// MÓDULO 7: SOPORTE Y ECO-CINE - REINCORPORADO Y AJUSTADO EXACTAMENTE A TU BD
// ====================================================================

app.post('/api/soporte/eco-cine', async (req, res) => {
    const { email, cantidad_envases } = req.body;

    if (!email || !cantidad_envases || cantidad_envases <= 0) {
        return res.status(400).json({ error: 'Cantidad de envases válida requerida.' });
    }

    const dbPromise = db.promise();
    try {
        const [user] = await dbPromise.query('SELECT id_usuario FROM usuarios WHERE email = ?', [email]);
        if (user.length === 0) return res.status(404).json({ error: 'Usuario no encontrado.' });

        const puntos_ganados = cantidad_envases * 10;
        
        const sqlEco = `INSERT INTO transacciones_eco_puntos (id_usuario, cantidad_envases, puntos_otorgados, fecha_transaccion) 
                        VALUES (?, ?, ?, NOW())`;
        await dbPromise.query(sqlEco, [user[0].id_usuario, cantidad_envases, puntos_ganados]);

        await dbPromise.query(
            `UPDATE membresias_usuario SET puntos_acumulados = puntos_acumulados + ? WHERE id_usuario = ?`,
            [puntos_ganados, user[0].id_usuario]
        );

        res.status(201).json({ 
            message: `🌱 ¡Gracias por reciclar! Has acumulado +${puntos_ganados} puntos en tu cuenta.` 
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Error al procesar la transacción Eco-Cine.' });
    }
});

app.post('/api/soporte/buzon', async (req, res) => {
    // CORRECCIÓN: Extraer las variables con los mismos nombres que manda el HTML
    const { email, tipo_reporte, comentario } = req.body; 

    if (!tipo_reporte || !comentario) {
        return res.status(400).json({ error: 'El tipo de reporte y el comentario son obligatorios.' });
    }

    const dbPromise = db.promise();
    try {
        let id_usuario = null;
        if (email) {
            const [user] = await dbPromise.query('SELECT id_usuario FROM usuarios WHERE email = ?', [email]);
            if (user.length > 0) id_usuario = user[0].id_usuario;
        }

        // Se inserta usando los parámetros correctos mapeados
        const sqlBuzon = `INSERT INTO buzon_experiencia_cliente (id_usuario, tipo_reporte, comentario, fecha_registro, estado_ticket) 
                          VALUES (?, ?, ?, NOW(), 'Abierto')`;
        await dbPromise.query(sqlBuzon, [id_usuario, tipo_reporte, comentario]);

        res.status(201).json({ message: '📩 Tu mensaje ha sido recibido de forma segura. ¡Gracias por ayudarnos a mejorar!' });
    } catch (error) {
        console.error("Error en buzón backend:", error);
        res.status(500).json({ error: 'Error al enviar al buzón de experiencia.' });
    }
});
// Levantar el Servidor
const PORT = 3000;
app.listen(PORT, () => {
    console.log(`Servidor backend corriendo en http://localhost:${PORT}`);
});